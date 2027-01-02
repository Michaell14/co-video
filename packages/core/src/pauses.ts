/**
 * Taking the pauses out of a film in which somebody talks.
 *
 * Where nobody speaks is known from listening to the files (`talkIn`), in seconds of each. From that
 * and the timeline comes a list of pauses in frames (`planPauses`), through every speed, ramp and
 * turn a clip has, which can be shown, changed and planned again as often as somebody likes. Taking
 * them out (`removePauses`) is one step of edits.
 *
 * - Several people who talk have a pause only where all of them are silent.
 * - A pause ends before the breath and the soft beginning of the next word, and begins after the last
 *   word has died away. What is heard in it besides, a laugh, a knock, a clap, is not cut into.
 * - A clip in which nobody says a word is a shot of its own, and stays.
 * - What is cut is what talks, with the picture that belongs to it. That is the one it is linked with, and
 *   every other camera that was there: the sound of its file has the same pauses. Everything else stays
 *   whole, and in its place beside the words (`takeOutTime`).
 */
import { VOICED, VOICE_HOP, type Spans, type VoiceNotes, recordedHere, speechIn } from './ducking';
import { type AudioPlan, type AudioVoice, audioPlan, piecesOf } from './mixdown';
import { type Span, takeOutTime } from './ops';
import { clipEnd, clipsOnTrack, frameOfMedia, linkedIds, mediaAt, trackLabel } from './query';
import { fpsOf } from './time';
import type { Clip, Edit, ID, Project } from './types';

// ─────────────────────────────────────────────────────────── listening ──

/** Hops (`VOICE_HOP`) before the first vowel of a word, and after the last, that belong to it at the most. */
const LEAD = 25;
const TAIL = 30;
/** Hops at each end of what `speechIn` gives that can be nothing but noise. */
const OFF = 5;
/** So many quiet hops in a row end what belongs to a word: fewer lie between a breath and the word. */
const DIP = 5;
/** dB above what is always heard from which on a sound belongs to a word, and to nobody in particular. */
const ABOVE = 5;
const LOUDER = 10;
/** dB below the loud places of the voice under which nothing belongs to it, and nothing else counts. */
const SOFTEST = 40;
const SOFTEST_ELSE = 30;
/** Hops that something else than a word lasts at the least, to be worth keeping. */
const LEAST_ELSE = 3;
/** Pauses on each side by which it is told how quiet it is where somebody laughs for all of one. */
const BESIDE = 4;
/** dB between the quieter and the louder moments of a noise that is only a noise. */
const EVEN = 4;

/** Sorted as numbers of 64 bits, for which nobody has to be asked: a file of hours has half a million of them. */
const sortedPart = (list: ArrayLike<number>, from = 0, to = list.length): Float64Array => {
  const out = new Float64Array(to - from);
  for (let i = from; i < to; i++) out[i - from] = list[i];
  return out.sort();
};
const at = (sorted: ArrayLike<number>, share: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];

/**
 * The stretches of a sound that belong to somebody who speaks in it, or in which something else is
 * heard, by the notes of a `VoiceMeter`: what may not be cut into. `speechIn` finds the words by their
 * vowels, which is right for music that goes down, and leaves the h and the breath before a word and
 * the room after it to whoever asks. None where nobody speaks at all.
 */
export function talkIn(notes: VoiceNotes, speech: Spans = speechIn(notes)): Spans {
  const { levels, pitches, airs } = notes;
  const words = speech.map(([a, b]) => [Math.round(a / VOICE_HOP), Math.round(b / VOICE_HOP)]);
  if (!words.length) return [];
  const n = levels.length;
  const said: number[] = [];
  for (const [from, to] of words) for (let i = from; i < Math.min(n, to); i++) said.push(levels[i]);
  const loud = at(sortedPart(said), 0.95);
  const gaps: Span[] = [];
  let last = 0;
  for (const [from, to] of [...words, [n, n]]) {
    gaps.push([last, Math.max(last, from)]);
    last = to;
  }
  // Two ears: over a hum or a fan a breath and an s are heard only in what lies above the pitches of a voice.
  const ears = (airs ? [levels, airs] : [levels]).map((heard) => ({ heard, floors: floorsOf(heard, gaps) }));
  /** Whether more is heard in a hop than is always heard in the gap `gap`, and than `least`. */
  const heard = (i: number, gap: number, above: number, least: number): boolean =>
    ears.some((ear) => ear.heard[i] > Math.max(ear.floors[gap] + above, least));

  // In a loud noise `speechIn` takes a little of it for the ends of a word. Some of that stays: a soft s
  // that the noise covers is not to be told from it.
  words.forEach((word, i) => {
    const [from, to] = word;
    const only = (hop: number, gap: number): boolean =>
      pitches[hop] < VOICED && !heard(hop, gap, ABOVE, loud - SOFTEST);
    const most = Math.min(OFF, (to - from - 1) >> 1);
    while (word[0] < from + most && only(word[0], i)) word[0]++;
    while (word[1] > to - most && only(word[1] - 1, i + 1)) word[1]--;
    gaps[i][1] = word[0];
    gaps[i + 1][0] = word[1];
  });

  const spans: [number, number][] = [];
  const add = (from: number, to: number): void => {
    const before = spans[spans.length - 1];
    if (before && from <= before[1]) before[1] = Math.max(before[1], to);
    else spans.push([from, to]);
  };
  /** The hop up to which the word at `from` goes on in the direction `by`, into a gap that ends at `end`. */
  const goesTo = (from: number, by: 1 | -1, most: number, end: number, gap: number): number => {
    let to = from;
    for (let k = 0, dip = 0; k < most && dip < DIP; k++) {
      const i = by < 0 ? from - k - 1 : from + k;
      if (by < 0 ? i < end : i >= end) break;
      if (heard(i, gap, ABOVE, loud - SOFTEST)) {
        to = by < 0 ? i : i + 1;
        dip = 0;
      } else dip++;
    }
    return to;
  };
  gaps.forEach(([from, to], gap) => {
    const a = gap === 0 ? from : goesTo(from, 1, TAIL, to, gap);
    const b = gap === words.length ? to : goesTo(to, -1, LEAD, a, gap);
    if (gap > 0) add(words[gap - 1][0], a);
    // What else is heard in between: a laugh, a cough, somebody who claps.
    const something = (i: number): boolean => heard(i, gap, LOUDER, loud - SOFTEST_ELSE);
    for (let k = a; k < b; k++) {
      if (!something(k)) continue;
      let end = k + 1;
      for (let i = end; i < b && i - end < DIP; i++) if (something(i)) end = i + 1;
      if (end - k >= LEAST_ELSE) add(k, end);
      k = end;
    }
    if (gap < words.length) add(b, words[gap][1]);
  });
  return spans.map(([a, b]) => [a * VOICE_HOP, b * VOICE_HOP] as const);
}

/** Hops with nothing of a voice in them that part two stretches of speech: a stop within a word is shorter. */
const BREAK = 10;
/** Hops with a pitch that a stretch has at the least, to be a word and not a knock. */
const SPOKEN = 3;
/** dB. What `saidIn` hears lies this much above what is always heard there. */
const CLEAR = 6;
/** Hops that what is always heard is told from at a time, how many such times on each side, and which share of them is quiet. */
const WHILE = 50;
const AROUND = 4;
const STILL = 0.1;

/**
 * The stretches in which something is said, parted by every pause of a fifth of a second or longer: what a
 * text is laid along. `talkIn` closes the short ones over a noise, where the soft end of a word cannot be
 * told from it, which is right for whoever cuts. Here it matters more that there is a pause than where
 * exactly it begins.
 */
export function saidIn(notes: VoiceNotes, talk: Spans): Spans {
  const { levels, pitches, airs } = notes;
  const n = levels.length;
  const ears = (airs ? [levels, airs] : [levels]).map((heard) => ({ heard, still: stillOf(heard) }));
  const own: number[] = [];
  for (let i = 0; i < n; i++) if (pitches[i] >= VOICED) own.push(levels[i]);
  if (!own.length) return [];
  const least = at(sortedPart(own), 0.95) - SOFTEST;
  const isHeard = (i: number): boolean =>
    ears.some(({ heard, still }) => heard[i] > Math.max(still[Math.floor(i / WHILE)] + CLEAR, least));
  const spans: [number, number][] = [];
  for (const [from, to] of talk) {
    let [first, end, pitched] = [-1, -1, 0];
    const close = (): void => {
      if (pitched >= SPOKEN) spans.push([first * VOICE_HOP, end * VOICE_HOP]);
      [first, pitched] = [-1, 0];
    };
    for (let i = Math.round(from / VOICE_HOP); i < Math.min(n, Math.round(to / VOICE_HOP)); i++) {
      const voiced = pitches[i] >= VOICED && levels[i] > least;
      if (!voiced && !isHeard(i)) continue;
      if (first >= 0 && i - end >= BREAK) close();
      if (first < 0) first = i;
      end = i + 1;
      if (voiced) pitched++;
    }
    close();
  }
  return spans;
}

/** How loud it is in every `WHILE` when nobody says anything: by the quietest moments for some seconds around it. */
function stillOf(heard: ArrayLike<number>): number[] {
  const low: number[] = [];
  for (let i = 0; i < heard.length; i += WHILE)
    low.push(at(sortedPart(heard, i, Math.min(heard.length, i + WHILE)), STILL));
  return low.map((_, k) => Math.min(...low.slice(Math.max(0, k - AROUND), k + AROUND + 1)));
}

/** How loud it is in each of the `gaps` between the words when nothing happens in it. */
function floorsOf(heard: ArrayLike<number>, gaps: readonly Span[]): number[] {
  const quiet = gaps.map(([from, to]) => {
    if (to - from < DIP) return null;
    const list = sortedPart(heard, from, to);
    const low = at(list, 0.2);
    return { low, even: at(list, 0.8) - low < EVEN };
  });
  return quiet.map((own, i) => {
    if (own?.even) return own.low;
    const near: number[] = [];
    for (let k = Math.max(0, i - BESIDE); k <= Math.min(quiet.length - 1, i + BESIDE); k++)
      if (quiet[k]) near.push(quiet[k]!.low);
    if (!near.length) return -Infinity;
    const usual = at(
      near.sort((a, b) => a - b),
      0.5,
    );
    return own ? Math.min(own.low, usual) : usual;
  });
}

/** Who knows what has been listened to: a `SpeechFinder` of the engine. */
export interface TalkHearing {
  /** `talkIn` of a file, in seconds of it; null while it is being listened to. */
  talk(assetId: ID): Spans | null;
  /** The file could not be listened to, so nothing is known of who speaks in it. */
  unheard?(assetId: ID): boolean;
}

// ──────────────────────────────────────────────────────────── the plan ──

/** What pauses are looked for in. A picture stands for the sound it is linked with. */
export interface PausePlace {
  clips?: readonly ID[];
  /** Every clip on these tracks, also what somebody else puts there in the meantime. */
  tracks?: readonly ID[];
}

/** What somebody asks for. */
export interface PauseRequest extends PausePlace {
  /** Seconds. A pause shorter than this stays: `PAUSE_LIMITS`. */
  shortest?: number;
  /** Seconds that are left of a pause after one word and before the next: `PAUSE_LIMITS`. */
  room?: number;
  /** The pauses that stay although they are found, by their `id`. */
  keep?: ReadonlySet<string>;
  /** Clips that are cut along although nothing says that they are of the talk: some of `PausePlan.whole`. */
  along?: readonly ID[];
}

export const DEFAULT_PAUSES = { shortest: 0.6, room: 0.15 };
/** What the two can be set to (seconds). With less, speech has no rhythm left. */
export const PAUSE_LIMITS = { shortest: [0.3, 3], room: [0.05, 0.5] } as const;
/** Seconds. For less than this nobody makes a cut. */
const WORTH = 0.1;
/** Seconds. What would be left of a clip for less than this beside a pause goes with it: it would only flash up. */
const SLIVER = 0.2;

/** A pause, and what goes of it: the frames `[from, to)` of the timeline. */
export interface Pause {
  /** The same pause has the same id in the next plan, also when it has moved on the timeline. */
  id: string;
  from: number;
  to: number;
  /** It is one of those that are to stay. */
  kept: boolean;
}

export interface PausePlan {
  /** The shortest pause that was looked for, in seconds, within `PAUSE_LIMITS`. */
  shortest: number;
  /** Seconds that are left beside each word, within `PAUSE_LIMITS`. */
  room: number;
  /** In the order of the timeline. */
  pauses: Pause[];
  /** Pauses that are long enough, of which the room beside the words leaves nothing to take out. */
  tight: number;
  /** Frames that go, all in all: the film is shorter by that. */
  frames: number;
  /** Clips that are cut: those that talk, and the pictures linked with them. */
  cut: ReadonlySet<ID>;
  /** Clips asked for in which nobody says a word: they are left as they are. */
  wordless: ID[];
  /**
   * Pictures that lie over a pause that goes and are not cut, as they are nobody who talks as far as
   * can be told. If one is, its lips part from the words: `PauseRequest.along`.
   */
  whole: ID[];
  /** Tracks that are locked and stay as they are, although time goes before what is on them ends. */
  stay: ID[];
  /** Why nothing can be taken out, for whoever asked; null when it can. */
  refused: string | null;
  /** The file for which that is, where it could not be listened to: whoever knows why says it in other words. */
  unheard: ID | null;
}

/** The clips of the timeline a voice of the plan is heard through: itself, or the compound clips it is in. */
function topsOf(
  plan: AudioPlan,
  buses: ReadonlyMap<string, AudioPlan['buses'][number]>,
  voice: AudioVoice,
): Clip[] {
  let bus = buses.get(voice.bus);
  let tops: Clip[] = [voice.clip];
  for (let depth = 0; bus && bus.into !== null && depth < 64; depth++) {
    const pieces = piecesOf(plan, bus.into);
    tops = pieces.map((piece) => piece.clip);
    bus = buses.get(pieces[0]?.into ?? '');
  }
  return tops;
}

/** The clips of the timeline that somebody asked for, those that are still there. */
const clipsAsked = (p: Project, { clips = [], tracks = [] }: PausePlace): ID[] => [
  ...clips.filter((id) => Object.hasOwn(p.clips, id)),
  ...tracks.flatMap((id) => clipsOnTrack(p, id).map((c) => c.id)),
];

interface Beside {
  ids: ID[];
  /** The clips whose files tell: the sounds, or a picture that has none beside it. */
  tell: Clip[];
}

interface Speakers {
  /** The sounds asked for that are heard, and the frames of the timeline from the first to the end of the last. */
  asked: Clip[];
  from: number;
  to: number;
  /** Voices of the mix whose words count in there and may not be cut into, each with the clips it is heard through. */
  voices: { voice: AudioVoice; tops: Clip[] }[];
  /** What else lies there and could be of the same talk, each clip with all it is linked with. */
  beside: Beside[];
}

/** Whether a sound is taken for a voice by what it is: music is linked with nothing, and not recorded here. */
export const takenForVoice = (p: Project, c: Clip): boolean => !!c.linkId || recordedHere(p, c);

/** The same, or because of where it lies. */
const mayTalk = (p: Project, c: Clip): boolean => !!p.tracks[c.trackId]?.speech || takenForVoice(p, c);

/** The file of a clip that can be listened to; null where there is none, and for a frame that stands. */
const fileOf = (p: Project, c: Clip): ID | null =>
  c.assetId && !c.freeze && Object.hasOwn(p.assets, c.assetId) && p.assets[c.assetId].hasAudio
    ? c.assetId
    : null;

/**
 * Whose words count. Besides those that were asked for these are everybody on a track that is marked as
 * speech, every recording made here, and every sound of a camera: whoever talks there must not lose a
 * word to somebody else's pause. Where all of a timeline is asked for, the music in it is not meant.
 */
function speakersOf(p: Project, place: PausePlace): Speakers {
  const plan = audioPlan(p);
  const buses = new Map(plan.buses.map((b) => [b.key, b]));
  const wanted = new Set<ID>();
  for (const id of clipsAsked(p, place)) for (const other of linkedIds(p, id)) wanted.add(other);
  const all: Speakers['voices'] = [];
  const heard = new Set<ID>();
  for (const voice of plan.voices) {
    const { assetId, freeze } = voice.clip;
    if (freeze || !assetId || !Object.hasOwn(p.assets, assetId)) continue;
    const tops = topsOf(plan, buses, voice);
    for (const top of tops) if (wanted.has(top.id)) heard.add(top.id);
    all.push({ voice, tops });
  }
  let asked = [...heard].map((id) => p.clips[id]).filter((c) => !!c && !p.tracks[c.trackId]?.locked);
  if (asked.some((c) => mayTalk(p, c))) asked = asked.filter((c) => mayTalk(p, c));
  const from = Math.min(...asked.map((c) => c.start));
  const to = Math.max(...asked.map(clipEnd));
  const mine = new Set(asked.map((c) => c.id));
  const voices = all.filter(
    ({ voice, tops }) =>
      voice.from < to && voice.to > from && tops.some((top) => mine.has(top.id) || mayTalk(p, top)),
  );
  const beside: Beside[] = [];
  const seen = new Set<ID>();
  for (const c of Object.values(p.clips)) {
    if (seen.has(c.id) || c.start >= to || clipEnd(c) <= from) continue;
    if (c.type !== 'video' && !(c.type === 'audio' && mayTalk(p, c))) continue;
    const ids = linkedIds(p, c.id);
    for (const id of ids) seen.add(id);
    if (ids.some((id) => mine.has(id))) continue;

    const group = ids.map((id) => p.clips[id]);
    const sounds = group.filter((d) => d.type === 'audio');
    const tell = (sounds.length ? sounds : group).filter((d) => fileOf(p, d));
    beside.push({ ids, tell });
  }
  return { asked, from, to, voices, beside };
}

/** The files that have to be listened to before the pauses in there can be planned. */
export function pauseFiles(p: Project, place: PausePlace): ID[] {
  const { asked, voices, beside } = speakersOf(p, place);
  if (!asked.length) return [];
  const files = new Set<ID>();
  for (const { voice } of voices) files.add(voice.clip.assetId!);
  for (const { tell } of beside) for (const c of tell) files.add(c.assetId!);
  return [...files];
}

/** A word on the timeline, in frames, and which second of which file each of its ends is. */
interface Word {
  from: number;
  to: number;
  first: string;
  last: string;
}

/** The words of a clip in the frames `[from, to)` of the timeline, by what is heard in its file. */
function* wordsIn(p: Project, c: Clip, from: number, to: number, spans: Spans): Generator<Word> {
  const end = mediaAt(c, c.duration, p);
  let i = 0;
  let hi = spans.length;
  while (i < hi) {
    const mid = (i + hi) >> 1;
    if (spans[mid][1] > c.sourceIn) hi = mid;
    else i = mid + 1;
  }
  const name = (second: number): string => `${c.assetId}@${second.toFixed(2)}`;
  for (; i < spans.length && spans[i][0] < end; i++) {
    const [a, b] = spans[i];
    let [first, last] = [frameOfMedia(c, a, p), frameOfMedia(c, b, p)];
    if (c.reverse) [first, last] = [c.duration - last, c.duration - first];
    const word = { from: Math.max(from, c.start + first), to: Math.min(to, c.start + last) };
    if (word.to > word.from) yield { ...word, first: name(c.reverse ? b : a), last: name(c.reverse ? a : b) };
  }
}

/** Who knows where something is said, down to the short pauses: a `SpeechFinder` of the engine. */
export interface WordHearing {
  /** `saidIn` of a file, in seconds of it; null while it is being listened to. */
  said(assetId: ID): Spans | null;
}

/** The files that have to be listened to before `talkOn` can answer. */
export const talkFiles = (p: Project, place: PausePlace): ID[] => [
  ...new Set(voicesOf(p, place).map((voice) => voice.clip.assetId!)),
];

/** What is heard through the clips asked for, and through nothing beside them. */
function voicesOf(p: Project, place: PausePlace): AudioVoice[] {
  const plan = audioPlan(p);
  const buses = new Map(plan.buses.map((b) => [b.key, b]));
  const wanted = new Set<ID>();
  for (const id of clipsAsked(p, place)) for (const other of linkedIds(p, id)) wanted.add(other);
  return plan.voices.filter(
    (voice) => fileOf(p, voice.clip) && topsOf(plan, buses, voice).some((top) => wanted.has(top.id)),
  );
}

/**
 * The stretches of the timeline in which somebody speaks in there, in frames and in order: null while one
 * of the files is still being listened to. Whether what is asked for is locked makes no difference,
 * because nothing is cut.
 */
export function talkOn(p: Project, place: PausePlace, hearing: WordHearing): Span[] | null {
  const all: Span[] = [];
  for (const { clip, from, to } of voicesOf(p, place)) {
    const said = hearing.said(clip.assetId!);
    if (!said) return null;
    for (const word of wordsIn(p, clip, from, to, said)) all.push([word.from, word.to]);
  }
  const out: Span[] = [];
  for (const [from, to] of all.sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/** The frames that the words `a`, from the one numbered `i` on, and `b` have in common in `[from, to)`. */
function shared(a: readonly Word[], b: readonly Word[], from: number, to: number, i = 0): number {
  let sum = 0;
  for (let k = 0; i < a.length && k < b.length && a[i].from < to;) {
    sum += Math.max(0, Math.min(a[i].to, b[k].to, to) - Math.max(a[i].from, b[k].from, from));
    if (a[i].to < b[k].to) i++;
    else k++;
  }
  return sum;
}

/** From which on two sounds are of the same talk, on a scale on which 0 is chance and 1 is the same. */
const SAME = 0.5;

/** How long a file is on, and for how much of that somebody is heard, talks in it, and both at once. */
interface Alike {
  on: number;
  heard: number;
  own: number;
  both: number;
}

/** Whether the words in a file are the words that are heard: they begin and end together. */
function isSame({ on, heard, own, both }: Alike): boolean {
  const chance = Math.sqrt(heard * own * (on - heard) * (on - own));
  return chance > 0 && (both * (on - heard - own + both) - (heard - both) * (own - both)) / chance >= SAME;
}

const within = (x: number, [least, most]: readonly [number, number]): number =>
  Math.min(most, Math.max(least, x));

const nameOf = (p: Project, trackId: ID): string =>
  p.tracks[trackId].name || trackLabel(p, p.tracks[trackId]);

/**
 * The pauses in some clips, by what `hearing` knows of the `pauseFiles`: null while one of them is still
 * being listened to. Quick enough to be asked for again whenever the project or a setting changes, so
 * that what somebody looks at is always true of the project as it is.
 */
export function planPauses(p: Project, request: PauseRequest, hearing: TalkHearing): PausePlan | null {
  const plan: PausePlan = {
    shortest: within(request.shortest ?? DEFAULT_PAUSES.shortest, PAUSE_LIMITS.shortest),
    room: within(request.room ?? DEFAULT_PAUSES.room, PAUSE_LIMITS.room),
    pauses: [],
    tight: 0,
    frames: 0,
    cut: new Set(),
    wordless: [],
    whole: [],
    stay: [],
    refused: null,
    unheard: null,
  };
  const refuse = (refused: string): PausePlan => ({ ...plan, refused });
  const { asked, voices, beside } = speakersOf(p, request);
  const chosen = clipsAsked(p, request);
  if (!chosen.length) return refuse('There is no clip here to remove pauses from.');
  if (!asked.length) {
    const locked = chosen.find((id) => p.tracks[p.clips[id].trackId]?.locked);
    if (locked) return refuse(`Unlock ${nameOf(p, p.clips[locked].trackId)} to remove its pauses.`);
    return refuse('No sound is heard in these clips.');
  }
  for (const id of pauseFiles(p, request)) if (!hearing.talk(id)) return null;
  // Silence is not to be told from a file that is not here, and somebody may speak in it.
  const missing = voices.map(({ voice }) => voice.clip.assetId!).find((id) => hearing.unheard?.(id));
  if (missing)
    return {
      ...refuse(`“${p.assets[missing].name}” cannot be listened to, so its pauses are not known.`),
      unheard: missing,
    };
  const fps = fpsOf(p.settings);
  const shortest = plan.shortest * fps;
  const room = plan.room * fps;

  // Everything that anybody says, in order, and what overlaps is one.
  const all: Word[] = [];
  /** The clips of the timeline through which somebody is heard who speaks. */
  const talking = new Set<ID>();
  for (const { voice, tops } of voices) {
    const spans = hearing.talk(voice.clip.assetId!)!;
    for (const word of wordsIn(p, voice.clip, voice.from, voice.to, spans)) all.push(word);
    for (const top of tops) {
      const from = Math.max(voice.from, top.start);
      const to = Math.min(voice.to, clipEnd(top));
      if (!talking.has(top.id) && !wordsIn(p, voice.clip, from, to, spans).next().done) talking.add(top.id);
    }
  }
  all.sort((a, b) => a.from - b.from || a.to - b.to);
  const words: Word[] = [];
  for (const word of all) {
    const last = words[words.length - 1];
    if (!last || word.from > last.to) words.push({ ...word });
    else if (word.to > last.to) Object.assign(last, { to: word.to, last: word.last });
  }
  /** The first word that ends behind `frame`. */
  const wordAfter = (frame: number): number => {
    let lo = 0;
    let hi = words.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (words[mid].to > frame) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };

  // Where pauses are looked for: under the clips asked for in which somebody speaks. A take that has been
  // cut up already can have a piece that is all pause, and that is no shot of its own.
  const takes = new Set(Array.from(talking, (id) => p.clips[id].assetId ?? p.clips[id].seqId));
  const speaks = (c: Clip): boolean => takes.has(c.assetId ?? c.seqId);
  plan.wordless = asked.filter((c) => !speaks(c)).map((c) => c.id);
  const places: Span[] = [];
  for (const c of asked.filter(speaks).sort((a, b) => a.start - b.start)) {
    const last = places[places.length - 1];
    if (last && c.start <= last[1]) last[1] = Math.max(last[1], clipEnd(c));
    else places.push([c.start, clipEnd(c)]);
  }
  if (!places.length) return refuse('Nobody speaks in these clips, so there are no pauses to remove.');

  // Who is cut: whoever talks, and whatever was recorded there, each with all it is linked with. A picture
  // that nothing can be told of is only cut where it was asked for by itself.
  const cut = new Set<ID>();
  const named = new Set(request.clips);
  for (const id of request.along ?? []) for (const other of linkedIds(p, id)) cut.add(other);
  for (const c of asked) if (speaks(c)) for (const id of linkedIds(p, c.id)) cut.add(id);
  // The sound of a second camera, which nobody hears, shows by its words that the picture is of the talk.
  const files = new Map<ID, Alike>();
  for (const c of beside.flatMap(({ tell }) => tell)) {
    const [from, to] = [c.start, clipEnd(c)];
    const own = [...wordsIn(p, c, from, to, hearing.talk(c.assetId!)!)];
    const sum = files.get(c.assetId!) ?? { on: 0, heard: 0, own: 0, both: 0 };
    const first = wordAfter(from);
    sum.on += c.duration;
    sum.heard += shared(words, [{ from, to, first: '', last: '' }], from, to, first);
    sum.own += shared(own, own, from, to);
    sum.both += shared(words, own, from, to, first);
    files.set(c.assetId!, sum);
  }
  for (const { ids, tell } of beside) {
    const talks =
      ids.some((id) => p.clips[id].type === 'audio' && speaks(p.clips[id])) ||
      tell.some((c) => isSame(files.get(c.assetId!)!)) ||
      (!tell.length && ids.some((id) => named.has(id) && p.clips[id].type === 'video'));
    if (talks) for (const id of ids) cut.add(id);
  }
  plan.cut = cut;
  // Where the clips that are cut begin and end anyway.
  const edges = new Set<number>();
  for (const id of cut) edges.add(p.clips[id].start).add(clipEnd(p.clips[id]));
  const ends = [...edges].sort((a, b) => a - b);
  /** The first of them at `frame` or behind it. */
  const edgeFrom = (frame: number): number => {
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ends[mid] >= frame) hi = mid;
      else lo = mid + 1;
    }
    return ends[lo] ?? Infinity;
  };

  const ids = new Map<string, number>();
  const sliver = SLIVER * fps;
  for (const [start, end] of places) {
    let i = wordAfter(start);
    for (let from = start; from < end; i++) {
      const before = words[i - 1];
      const after = words[i];
      const to = Math.min(end, Math.max(from, after?.from ?? end));
      if (to - from >= shortest) {
        // A little beyond, up to a cut that is there anyway, but never up to a word.
        const least = before ? Math.ceil(before.to) : 0;
        const most = after ? Math.floor(after.from) : Infinity;
        let first = Math.ceil(Math.max(from, before ? before.to + room : 0) - 1e-6);
        let last = Math.floor(Math.min(to, after ? after.from - room : Infinity) + 1e-6);
        const head = edgeFrom(Math.max(least, first - sliver));
        if (head < first) first = head;
        for (let edge = edgeFrom(last + 1); edge <= Math.min(most, last + sliver);) {
          last = edge;
          edge = edgeFrom(edge + 1);
        }
        first = Math.max(first, plan.pauses[plan.pauses.length - 1]?.to ?? 0);
        if (last - first >= Math.max(2, WORTH * fps)) {
          const name = `${from > start ? before.last : 'start'}>${to < end ? after.first : 'end'}`;
          // The same words can be in the film twice.
          const count = (ids.get(name) ?? 0) + 1;
          ids.set(name, count);
          const id = count > 1 ? `${name}#${count}` : name;
          plan.pauses.push({ id, from: first, to: last, kept: request.keep?.has(id) ?? false });
        } else plan.tight++;
      }
      from = Math.max(from, after?.to ?? end);
    }
  }

  const going = plan.pauses.filter((pause) => !pause.kept);
  plan.frames = going.reduce((sum, { from, to }) => sum + to - from, 0);
  if (!going.length) return plan;

  // A lock keeps a track as it is. That is no trouble unless something on it belongs to what moves.
  const first = going[0].from;
  const locked = Object.values(p.clips).filter((c) => p.tracks[c.trackId]?.locked && clipEnd(c) > first);
  for (const c of locked) {
    if (cut.has(c.id) || linkedIds(p, c.id).some((id) => !p.tracks[p.clips[id].trackId]?.locked))
      return refuse(`Unlock ${nameOf(p, c.trackId)} to remove the pauses: a clip on it has to move too.`);
  }
  plan.stay = [...new Set(locked.map((c) => c.trackId))];
  plan.whole = Object.values(p.clips)
    .filter((c) => {
      if (c.type !== 'video' || cut.has(c.id) || p.tracks[c.trackId]?.locked) return false;
      return going.some(({ from, to }) => from < clipEnd(c) && to > c.start);
    })
    .map((c) => c.id);
  return plan;
}

/** What taking the pauses out has done, besides the edits. */
export interface PausesRemoved {
  edits: Edit[];
  /**
   * What it did to time, for all that stands at a frame without being a clip: the last pause first, so
   * that each lies where it was. `by` is below zero.
   */
  spans: { from: number; by: number }[];
  /** Clips that lay in a pause and nowhere else, and had no room beside it. */
  gone: ID[];
  /** Clips that were not cut and are shorter now: titles, pictures over the talk, music at the end of the film. */
  shortened: ID[];
}

/**
 * Take the pauses of a plan out, all but those that are kept. `p` is the project the plan was made for.
 * Clips on the tracks in `leave` are not touched: captions, which go by rules of their own.
 */
export function removePauses(p: Project, plan: PausePlan, leave?: ReadonlySet<ID>): PausesRemoved {
  const holes = plan.refused
    ? []
    : plan.pauses.filter((x) => !x.kept).map(({ from, to }): Span => [from, to]);
  return {
    ...takeOutTime(p, holes, plan.cut, leave),
    spans: holes.map(([from, to]) => ({ from, by: from - to })).reverse(),
  };
}
