/**
 * What a compound clip looks like on the timeline: which files lie behind it, whether a part of it
 * cannot be shown, which picture each tile of its filmstrip shows, how loud each column of its
 * waveform is, and which stretch of it is empty.
 *
 * All of it is read from the sequence the clip shows, by the maps the renderer and the mixer go
 * by, so that the clip on the timeline agrees with what is seen and heard. It is asked for while
 * a lane is painted, and so for the tiles and the columns that are in view and no others.
 */
import {
  audibleTracks,
  audioPlan,
  clipEnd,
  clipGainAt,
  clipsOnTrack,
  dbToGain,
  everySequence,
  findIndexAtOrBefore,
  fpsOf,
  framesShown,
  heardThrough,
  innerFrameAt,
  instanceState,
  MAIN,
  MAX_NEST,
  mediaAt,
  onIdentityClock,
  piecesOf,
  secondsToFrame,
  sequenceOf,
  sequenceSpan,
  soundInside,
  tracksOf,
  trackVolumeAt,
  viewOf,
  within,
  type Asset,
  type AudioBus,
  type AudioPlan,
  type AudioSend,
  type AudioVoice,
  type Clip,
  type HeardVoice,
  type ID,
  type Project,
  type Sequence,
  type Track,
} from '@tandem/core';
import type { Arrival } from '../../session/arriving';
import { tileStep, tileTime } from './laneTimes';
import { sameTimeline } from './layout';
import type { Waveform } from './mediaCache';

type Settings = Project['settings'];

// ─────────────────────────────────────────────────────────── what is inside ──

/**
 * Everything that is inside a sequence, however far down. It is the same object for as long as
 * none of it changes, whoever changes what else of the project: a clip that shows the sequence
 * looks different only when this is another object.
 */
export interface Inside {
  /** The tracks and the clips of the sequence and of every one it leads to. */
  readonly records: readonly object[];
  /** The files behind the pictures, and behind the sound. */
  readonly pictures: ReadonlySet<ID>;
  readonly sounds: ReadonlySet<ID>;
  /** The sequence itself and every one it leads to, those that no longer exist too. */
  readonly leadsTo: ReadonlySet<ID>;
}

/** What one record of clips has itself: the files it uses, the sequences it shows, and the clips that show them. */
interface Own {
  pictures: ID[];
  sounds: ID[];
  shows: ID[];
  /** In order of start. */
  compounds: Clip[];
}

const NOTHING: Inside = { records: [], pictures: new Set(), sounds: new Set(), leadsTo: new Set() };

const owned = new WeakMap<Sequence['clips'], Own>();

function ownOf(clips: Sequence['clips']): Own {
  let own = owned.get(clips);
  if (own) return own;
  const pictures = new Set<ID>();
  const sounds = new Set<ID>();
  const shows = new Set<ID>();
  const compounds: Clip[] = [];
  for (const c of Object.values(clips)) {
    if (c.seqId != null) {
      shows.add(c.seqId);
      compounds.push(c);
    } else if (c.assetId) (c.type === 'audio' ? sounds : pictures).add(c.assetId);
  }
  compounds.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  own = { pictures: [...pictures], sounds: [...sounds], shows: [...shows], compounds };
  owned.set(clips, own);
  return own;
}

/** By every sequence of a project, what was found to be inside each one that was asked about. */
const looked = new WeakMap<Readonly<Record<ID, Sequence>>, Map<ID, Inside>>();
/** By the clips of a sequence, what was inside it the last time it was looked into. */
const latest = new WeakMap<Sequence['clips'], Inside>();

/** What is inside the sequence `seq` of the project: see `Inside`. */
export function insideOf(p: Project, seq: ID): Inside {
  const all = everySequence(p);
  let known = looked.get(all);
  if (!known) looked.set(all, (known = new Map()));
  const found = known.get(seq);
  if (found) return found;
  if (!Object.hasOwn(all, seq)) {
    known.set(seq, NOTHING);
    return NOTHING;
  }
  const records: object[] = [];
  const pictures = new Set<ID>();
  const sounds = new Set<ID>();
  // Each sequence once, however many ways lead to it: sequences can show one another in a loop.
  const seen = new Set<ID>([seq]);
  for (const id of seen) {
    if (!Object.hasOwn(all, id)) continue;
    const { tracks, clips } = all[id];
    records.push(tracks, clips);
    const own = ownOf(clips);
    for (const file of own.pictures) pictures.add(file);
    for (const file of own.sounds) sounds.add(file);
    for (const next of own.shows) seen.add(next);
  }
  const top = all[seq].clips;
  const before = latest.get(top);
  const same =
    !!before && before.records.length === records.length && before.records.every((r, i) => r === records[i]);
  const inside = same ? before : { records, pictures, sounds, leadsTo: seen };
  latest.set(top, inside);
  known.set(seq, inside);
  return inside;
}

const NO_FILES: ReadonlySet<ID> = new Set();

/** The files a clip shows or plays: its own, or for a compound clip those inside it. */
export function filesOf(p: Project, c: Clip): ReadonlySet<ID> {
  if (c.seqId == null) return NO_FILES;
  const inside = insideOf(p, c.seqId);
  return c.type === 'audio' ? inside.sounds : inside.pictures;
}

/** What can be had of the files of a project: those it lists, and those of them that are offline. */
interface Files {
  assets: Project['assets'];
  offline: ReadonlySet<ID>;
}

/**
 * The answers to a question about some files, for each set of them the last one. A thousand pieces of
 * one compound clip have one set of files, and it is gone through once for all of them.
 */
function askedOnce(ask: (files: ReadonlySet<ID>, a: Files, b: Files) => boolean): typeof ask {
  const known = new WeakMap<ReadonlySet<ID>, { a: Files; b: Files; answer: boolean }>();
  const same = (x: Files, y: Files): boolean => x.assets === y.assets && x.offline === y.offline;
  return (files, a, b) => {
    const last = known.get(files);
    if (last && same(last.a, a) && same(last.b, b)) return last.answer;
    const answer = ask(files, a, b);
    known.set(files, { a, b, answer });
    return answer;
  };
}

const someLacking = askedOnce((files, { assets, offline }) => {
  for (const id of files) if (!assets[id] || offline.has(id)) return true;
  return false;
});

const allAsBefore = askedOnce((files, a, b) => {
  for (const id of files)
    if (a.assets[id] !== b.assets[id] || a.offline.has(id) !== b.offline.has(id)) return false;
  return true;
});

/**
 * Whether what is behind a compound clip cannot be had: a file inside it is gone from the project
 * or offline, or the sequence it shows is gone itself.
 */
export function lacksFile(p: Project, c: Clip, offline: ReadonlySet<ID>): boolean {
  if (c.seqId != null && !sequenceOf(p, c.seqId)) return true;
  const now = { assets: p.assets, offline };
  return someLacking(filesOf(p, c), now, now);
}

/**
 * How far the file of a clip is that somebody is sending: for a compound clip, the one inside it
 * that has the furthest to go. `awaited` are the files that are not here yet, with who sends them.
 */
export function arrivalFor(p: Project, c: Clip, awaited: ReadonlyMap<ID, Arrival>): Arrival | null {
  if (!awaited.size) return null;
  if (c.seqId == null) return (c.assetId && awaited.get(c.assetId)) || null;
  let last: Arrival | null = null;
  for (const [id, arrival] of awaited)
    if ((!last || arrival.percent < last.percent) && filesOf(p, c).has(id)) last = arrival;
  return last;
}

/**
 * Whether two projects paint a compound clip the same way, when the clip itself is the same in
 * both: the sequence it shows has the same in it, and the files behind that are as they were.
 */
export function sameInside(
  a: { project: Project; offline: ReadonlySet<ID> },
  b: { project: Project; offline: ReadonlySet<ID> },
  c: Clip,
): boolean {
  if (c.seqId == null) return true;
  if (insideOf(a.project, c.seqId) !== insideOf(b.project, c.seqId)) return false;
  if (a.project.assets === b.project.assets && a.offline === b.offline) return true;
  return allAsBefore(
    filesOf(b.project, c),
    { assets: a.project.assets, offline: a.offline },
    { assets: b.project.assets, offline: b.offline },
  );
}

const listings = new WeakMap<ReadonlySet<ID>, { assets: Project['assets']; listing: object }>();

/** Which of `files` a project lists, as an object: the same one until a file goes or one comes back. */
function listingOf(files: ReadonlySet<ID>, assets: Project['assets']): object {
  const last = listings.get(files);
  if (last?.assets === assets) return last.listing;
  let listing = last?.listing ?? {};
  if (last)
    for (const id of files)
      if (Object.hasOwn(last.assets, id) !== Object.hasOwn(assets, id)) {
        listing = {};
        break;
      }
  listings.set(files, { assets, listing });
  return listing;
}

/**
 * The answer `ask` gives of a compound clip, asked again only when the clip, something inside it, the
 * settings or the timeline it is on have changed, or a file that sounds inside it was removed from
 * the project or came back. Every compound clip in view is asked about at every step of a drag, and
 * what is inside the others has not changed.
 */
function keptFor<T>(ask: (p: Project, c: Clip) => T): (p: Project, c: Clip) => T {
  const kept = new WeakMap<
    Clip,
    { inside: Inside; settings: Settings; on: ID; listing: object; answer: T }
  >();
  return (p, c) => {
    const inside = c.seqId == null ? NOTHING : insideOf(p, c.seqId);
    const { settings, seq: on } = p;
    const listing = listingOf(inside.sounds, p.assets);
    const before = kept.get(c);
    if (
      before?.inside === inside &&
      sameTimeline(before.settings, settings) &&
      before.on === on &&
      before.listing === listing
    )
      return before.answer;
    const answer = ask(p, c);
    kept.set(c, { inside, settings, on, listing, answer });
    return answer;
  };
}

/** `soundInside` of a clip of the timeline `p` shows. */
export const heardInside = keptFor((p, c) => soundInside(p, c));

// ─────────────────────────────────────────────── a part that cannot be shown ──

/** A compound clip somewhere inside another one that shows nothing, or is not heard, where it lies. */
export interface FaultInside {
  /** The sequence is gone, is one of those it lies in, or lies deeper than compound clips can be nested. */
  why: 'missing' | 'loop' | 'deep';
  /** The sequence it shows. */
  seq: ID;
  /** The sequence it lies on the timeline of. */
  within: ID;
}

/**
 * The most compound clips that are looked at for one. Where sequences show each other in circles, the
 * ways down multiply and none of them can be left out; a project that was made by editing has none.
 */
const FAULT_LOOKS = 20_000;

/**
 * By every sequence of a project, the stretches of sequences in which nothing is wrong, so that what
 * a thousand clips show is gone through once. One set for what is seen and one for what is heard.
 */
const faultless = new WeakMap<object, { settings: Settings; seen: Set<string>; heard: Set<string> }>();

function faultlessIn(p: Project, audio: boolean): Set<string> {
  const all = everySequence(p);
  let known = faultless.get(all);
  if (!known || !sameTimeline(known.settings, p.settings))
    faultless.set(all, (known = { settings: p.settings, seen: new Set(), heard: new Set() }));
  return audio ? known.heard : known.seen;
}

/**
 * The compound clip that is at fault in the frames `[from, to)` of the sequence `seq`, reached by way
 * of `path`: the first of those on its own timeline, else one further down. Those that are switched
 * off, or on a track that is not shown or not heard, would show nothing anyway and do not count.
 */
function faultWithin(
  p: Project,
  seq: ID,
  from: number,
  to: number,
  path: readonly ID[],
  audio: boolean,
  walk: { left: number; clean: Set<string> },
): FaultInside | null {
  // What is found holds for every way here that is as long, unless a sequence on the way is shown
  // again further down: then it is the way that decides what lies inside itself.
  const key = `${seq}|${path.length}|${from}|${to}`;
  const { leadsTo } = insideOf(p, seq);
  const anyWay = !path.some((id) => leadsTo.has(id));
  if (anyWay && walk.clean.has(key)) return null;
  const view = viewOf(p, seq);
  const inside = [...path, seq];
  const heard = audio ? audibleTracks(view) : null;
  const counts = (c: Clip): boolean => {
    if (!c.enabled || (c.type === 'audio') !== audio) return false;
    // At any speed but its own the sound of one is silent whatever is inside.
    if (heard) return heard.has(c.trackId) && !c.audioMuted && !atAnotherSpeed(c);
    return view.tracks[c.trackId]?.hidden === false;
  };
  const further: Clip[] = [];
  for (const c of within(ownOf(view.clips).compounds, from, to)) {
    if (--walk.left < 0) break;
    if (!counts(c)) continue;
    const state = instanceState(p, c, inside);
    if (state === 'ok') further.push(c);
    else if (state !== 'empty') return { why: state, seq: c.seqId as ID, within: seq };
  }
  for (const c of further) {
    const a = innerFrameAt(c, Math.max(from, c.start) - c.start, p);
    const b = innerFrameAt(c, Math.min(to, clipEnd(c)) - c.start - 1, p);
    const fault = faultWithin(p, c.seqId as ID, Math.min(a, b), Math.max(a, b) + 1, inside, audio, walk);
    if (fault) return fault;
  }
  if (anyWay && walk.left >= 0) walk.clean.add(key);
  return null;
}

/** Whether a clip plays what it shows at another speed than it has, backwards, or as one held frame. */
export const atAnotherSpeed = (c: Clip): boolean => !onIdentityClock(c);

/**
 * What is at fault inside the compound clip `c` of the timeline `p` shows: a compound clip in the
 * frames it shows, however far down, that would be drawn and is missing, lies inside itself or lies
 * too deep, counted from that timeline. For the sound of one, a sound in there that would be heard.
 * Null when there is none, and when `c` itself shows nothing for one of those reasons.
 */
export const faultInside = keptFor((p, c): FaultInside | null => {
  if (c.seqId == null || instanceState(p, c) !== 'ok') return null;
  const audio = c.type === 'audio';
  if (audio && atAnotherSpeed(c)) return null;
  const [from, to] = framesShown(p, c);
  const walk = { left: FAULT_LOOKS, clean: faultlessIn(p, audio) };
  return faultWithin(p, c.seqId, from, to, [p.seq], audio, walk);
});

/** What a fault inside a compound clip is, in a sentence that names the one at fault and what to do about it. */
export function faultSentence(p: Project, { why, seq, within }: FaultInside, audio: boolean): string {
  const called = (id: ID): string => `“${sequenceOf(p, id)?.name || 'Compound clip'}”`;
  const so = audio ? 'plays nothing' : 'shows nothing';
  if (why === 'missing')
    return `A compound clip inside ${called(within)} has been deleted, so that part ${so}; open ${called(within)} and delete the clip that is left.`;
  if (why === 'loop')
    return `${called(seq)} lies inside itself, so that part ${so}; open ${called(within)} and delete it there.`;
  return `${called(seq)} inside ${called(within)} lies more than ${MAX_NEST} compound clips deep here, so that part ${so}; take apart one of those around it.`;
}

// ────────────────────────────────────────────────────── where it shows nothing ──

/** Frames `[from, to)` of a clip, counted from its start. */
export interface Stretch {
  from: number;
  to: number;
}

/** The first of the numbers `0…count` at which `is` holds, for something that holds from there on. */
export function firstWhere(count: number, is: (n: number) => boolean): number {
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (is(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * The stretches of a compound clip that lie outside what its sequence has in it, before its first
 * clip begins or after its last one has ended: nothing is seen or heard there. All of the clip
 * when it can show nothing at all. A pause between two clips inside is part of the contents.
 */
export function emptyStretches(p: Project, c: Clip): Stretch[] {
  if (c.seqId == null || c.duration <= 0) return [];
  const span = instanceState(p, c) === 'ok' ? sequenceSpan(p, c.seqId) : null;
  if (!span) return [{ from: 0, to: c.duration }];
  // The frame inside only ever goes one way as the clip plays, on a speed ramp as well, so the
  // two places where it passes an end of the contents are found by halving.
  const early = (f: number): boolean => innerFrameAt(c, f, p) < span.start;
  const late = (f: number): boolean => innerFrameAt(c, f, p) >= span.end;
  const first = c.reverse ? late : early;
  const last = c.reverse ? early : late;
  // Most clips lie within the contents from end to end, which their two ends tell.
  const begins = first(0) ? firstWhere(c.duration, (f) => !first(f)) : 0;
  const ends = last(c.duration - 1) ? firstWhere(c.duration, last) : c.duration;
  const out: Stretch[] = [];
  if (begins > 0) out.push({ from: 0, to: begins });
  if (ends < c.duration && ends >= begins) out.push({ from: ends, to: c.duration });
  return out;
}

/**
 * The frames of the open sequence that are seen through the clip it was opened through, for the
 * way in `path`: `from` up to `to`. Null when it was opened through no clip, or through one that
 * plays it at another speed, backwards or held, where no stretch of the timeline inside is one
 * of the clip.
 */
export function shownThrough(p: Project, path: readonly { seq: ID; via: ID | null }[]): Stretch | null {
  const open = path[path.length - 1];
  if (!open || open.via === null) return null;
  const outer = path.length > 1 ? path[path.length - 2].seq : MAIN;
  const clips = viewOf(p, outer).clips;
  const c = Object.hasOwn(clips, open.via) ? clips[open.via] : undefined;
  if (!c || c.seqId !== open.seq || atAnotherSpeed(c)) return null;
  const from = secondsToFrame(c.sourceIn, p.settings);
  return { from, to: from + c.duration };
}

// ─────────────────────────────────────────────────────────────── its picture ──

/** The picture a tile of a compound clip's filmstrip shows. */
export interface TilePicture {
  asset: Asset;
  /** Null for a still, which has one picture. Else the second of the file, and how far apart its thumbnails are asked for. */
  at: { time: number; step: number } | null;
}

/**
 * The most clips that are looked at for one tile. A handful will do in any project that was made
 * by editing; a document can be put together in which the ways down multiply into billions.
 */
const TILE_LOOKS = 400;

const reaches = new WeakMap<readonly Clip[], number[]>();

/** For a track's clips in order of start: how far the clips up to and including each one reach. */
function reachOf(list: readonly Clip[]): number[] {
  let reach = reaches.get(list);
  if (reach) return reach;
  let most = -Infinity;
  reach = list.map((c) => (most = Math.max(most, clipEnd(c))));
  reaches.set(list, reach);
  return reach;
}

/** The clip of a track, in order of start, that is seen at `frame`: the one that begins last of those over it. */
function seenAt(list: readonly Clip[], frame: number): Clip | null {
  const reach = reachOf(list);
  for (let i = findIndexAtOrBefore(list, frame); i >= 0 && reach[i] > frame; i--)
    if (clipEnd(list[i]) > frame && list[i].enabled) return list[i];
  return null;
}

/**
 * The picture under a tile that begins `local` frames into the compound clip `c` (a real number:
 * tiles do not fall on frames) and is `frames` wide: that of the topmost film or still inside, at
 * the frame of the sequence the clip shows there. Compound clips inside are gone into the same
 * way. Null where there is none, a title or a solid by itself included.
 */
export function tilePicture(p: Project, c: Clip, local: number, frames: number): TilePicture | null {
  if (c.seqId == null || instanceState(p, c) !== 'ok') return null;
  const frame = innerFrameAt(c, Math.floor(local), p);
  // How much of the sequence the tile covers says how fine its picture has to be.
  const covers = Math.abs(innerFrameAt(c, Math.floor(local + frames), p) - frame);
  return pictureIn(viewOf(p, c.seqId), frame, covers, [p.seq]);
}

/**
 * The picture that the timeline `p` shows has at `frame`, for something that covers `frames` of
 * it: see `tilePicture`. `path` is the timelines it is looked at through, for a compound clip that
 * comes round to one of them.
 */
export function pictureIn(p: Project, frame: number, frames: number, path: ID[] = []): TilePicture | null {
  const looks = { left: TILE_LOOKS };
  const into = (view: Project, clip: Clip, at: number, wide: number, path: ID[]): TilePicture | null => {
    if (clip.seqId == null || instanceState(p, clip, path) !== 'ok') return null;
    const inner = innerFrameAt(clip, Math.floor(at), view);
    const covers = Math.abs(innerFrameAt(clip, Math.floor(at + wide), view) - inner);
    return pictureAt(viewOf(p, clip.seqId), inner, covers, [...path, clip.seqId]);
  };
  const pictureAt = (view: Project, frame: number, wide: number, path: ID[]): TilePicture | null => {
    const tracks = tracksOf(view).video;
    for (let i = tracks.length - 1; i >= 0; i--) {
      if (tracks[i].hidden) continue;
      if (--looks.left < 0) return null;
      const seen = seenAt(clipsOnTrack(view, tracks[i].id), frame);
      if (!seen) continue;
      const at = frame - seen.start;
      if (seen.seqId != null) {
        const picture = into(view, seen, at, wide, path);
        if (picture) return picture;
        continue;
      }
      const asset = seen.assetId ? view.assets[seen.assetId] : undefined;
      if (!asset) continue;
      if (seen.type === 'image') return { asset, at: null };
      if (seen.type === 'video')
        return { asset, at: { time: tileTime(seen, view, at), step: tileStep(seen, view, at, wide) } };
    }
    return null;
  };
  return pictureAt(p, frame, frames, [...path, p.seq]);
}

// ───────────────────────────────────────────────────────────────── its sound ──

const alone = new WeakMap<Clip, { inside: Inside; settings: Settings; project: Project }>();

/**
 * The plan of `p` in which the sound of the compound clip `c` is heard. That is the plan of the
 * project itself, unless the clip or its track is muted, or another track plays solo. A waveform
 * is drawn for such a clip as well, and comes from a plan of the clip by itself.
 */
function planWith(p: Project, c: Clip): AudioPlan {
  const plan = audioPlan(p);
  if (sendsOf(plan).has(c.id)) return plan;
  const track = p.tracks[c.trackId];
  if (!track || (c.enabled && !c.audioMuted && !track.muted && !Object.values(p.tracks).some((t) => t.solo)))
    return plan;
  const inside = insideOf(p, c.seqId as ID);
  let made = alone.get(c);
  if (!made || made.inside !== inside || !sameTimeline(made.settings, p.settings)) {
    const project: Project = {
      ...p,
      tracks: { [track.id]: { ...track, muted: false, solo: false } },
      clips: { [c.id]: { ...c, enabled: true, audioMuted: false } },
    };
    alone.set(c, (made = { inside, settings: p.settings, project }));
  }
  return audioPlan(made.project);
}

const sendKeys = new WeakMap<AudioPlan, Set<string>>();

/** The keys of the compound clips that sound in a plan. */
function sendsOf(plan: AudioPlan): Set<string> {
  let keys = sendKeys.get(plan);
  if (!keys) sendKeys.set(plan, (keys = new Set(plan.sends.map((s) => s.key))));
  return keys;
}

const heardIn = new WeakMap<AudioPlan, Map<string, readonly HeardVoice[]>>();

/** `heardThrough`, kept with the plan: a lane is painted many times over from the same one. */
function heardOf(plan: AudioPlan, key: string): readonly HeardVoice[] {
  let known = heardIn.get(plan);
  if (!known) heardIn.set(plan, (known = new Map()));
  let heard = known.get(key);
  if (!heard) known.set(key, (heard = heardThrough(plan, key)));
  return heard;
}

/**
 * What is heard through the sound of a compound clip on the timeline `p` shows, muted or not, in
 * the order it begins to sound.
 */
export const soundsIn = (p: Project, c: Clip): readonly HeardVoice[] => heardOf(planWith(p, c), c.id);

/** What the sound on a bus goes through before it comes to the compound clip on the timeline itself. */
interface Way {
  /** The faders of the tracks on the way, as one gain. */
  faders: number;
  /** The tracks on the way whose volume has points, each with how many frames later it lies here. */
  lines: { track: Track; by: number }[];
  /** The compound clips on the way, each as the pieces it is in. */
  through: (readonly AudioSend[])[];
}

const ways = new WeakMap<AudioPlan, Map<string, Way>>();

function wayOut(plan: AudioPlan, key: string): Way {
  let known = ways.get(plan);
  if (!known) ways.set(plan, (known = new Map()));
  let way = known.get(key);
  if (way) return way;
  way = { faders: 1, lines: [], through: [] };
  const buses = busesOf(plan);
  let bus = buses.get(key);
  // No way out is longer than compound clips nest; a bus into the master is one of the timeline's own.
  for (let steps = 0; bus && bus.into !== null && steps < 64; steps++) {
    if (bus.track.volumeKeys?.length) way.lines.push(bus);
    else way.faders *= dbToGain(bus.track.volume);
    const pieces = piecesOf(plan, bus.into);
    const next: AudioBus | undefined = pieces.length ? buses.get(pieces[0].into) : undefined;
    // The last one is the clip on the timeline, whose own volume and fades are drawn as any clip's.
    if (next && next.into !== null) way.through.push(pieces);
    bus = next;
  }
  known.set(key, way);
  return way;
}

const busKeys = new WeakMap<AudioPlan, Map<string, AudioBus>>();

function busesOf(plan: AudioPlan): Map<string, AudioBus> {
  let buses = busKeys.get(plan);
  if (!buses) busKeys.set(plan, (buses = new Map(plan.buses.map((b): [string, AudioBus] => [b.key, b]))));
  return buses;
}

/** How loud a voice is at `frame` of the timeline by the time it comes to the compound clip it is heard through. */
function gainAt(plan: AudioPlan, voice: AudioVoice, frame: number, fps: number): number {
  const way = wayOut(plan, voice.bus);
  let gain = way.faders * clipGainAt(voice.clip, frame - voice.clip.start);
  for (const { track, by } of way.lines) gain *= dbToGain(trackVolumeAt(track, (frame - by) / fps));
  for (const pieces of way.through) {
    if (gain === 0) return 0;
    // The piece in whose frames this one lies: the first that ends after it.
    const piece =
      pieces[
        Math.min(
          pieces.length - 1,
          firstWhere(pieces.length, (i) => frame < pieces[i].to),
        )
      ];
    gain *= clipGainAt(piece.clip, frame - piece.clip.start);
  }
  return gain;
}

/** The loudest of a file's peaks in the stretch of it that a clip plays over its frames `[from, to)`. */
function peakOver(
  c: Clip,
  p: Project,
  from: number,
  to: number,
  wave: Pick<Waveform, 'peaks' | 'perSecond'>,
): number {
  const a = c.reverse ? mediaAt(c, c.duration - to, p) : mediaAt(c, from, p);
  const b = c.reverse ? mediaAt(c, c.duration - from, p) : mediaAt(c, to, p);
  if (b <= 0) return 0;
  const { peaks, perSecond } = wave;
  // A place that falls on the edge of two peaks by the arithmetic is not to be taken for the one before.
  const i0 = Math.max(0, Math.floor(a * perSecond + 1e-6));
  const i1 = Math.min(peaks.length - 1, Math.max(i0, Math.ceil(b * perSecond - 1e-6) - 1));
  let peak = 0;
  for (let i = i0; i <= i1; i++) if (peaks[i] > peak) peak = peaks[i];
  return peak;
}

/** The columns of a waveform that are painted: whole pixels `[from, to)`, with the clip's first frame at `x0`. */
export interface Columns {
  x0: number;
  from: number;
  to: number;
  /** Pixels to a frame. */
  ppf: number;
}

export interface SoundColumns {
  /** For each column the loudest of what is heard there, before the clip's own volume and fades: 1 is full scale. */
  peaks: Float32Array;
  /** 1 for each column under which a file has not been read yet. */
  pending: Uint8Array;
}

/**
 * The waveform of the sound of a compound clip, column by column: of the clips heard through it
 * under a column the loudest one, at the level at which it comes out of the tracks and the
 * compound clips it is in. `waveOf` gives the waveform of a file, as far as it has been read.
 *
 * Each clip inside is gone through once, over the columns that it has: the work grows with the
 * width that is painted and with how many clips sound at a time, and not with the length of the
 * sequence times the number of columns.
 */
export function soundColumns(
  p: Project,
  c: Clip,
  columns: Columns,
  waveOf: (asset: Asset) => Pick<Waveform, 'peaks' | 'perSecond' | 'loaded' | 'done'> | null,
): SoundColumns {
  const { x0, from: first, to: end, ppf } = columns;
  const width = Math.max(0, end - first);
  const peaks = new Float32Array(width);
  const pending = new Uint8Array(width);
  const plan = planWith(p, c);
  const begins = c.start;
  const fps = fpsOf(p.settings);
  // Where on the timeline the left edge of a column lies.
  const frameAt = (x: number): number => begins + (x - x0) / ppf;
  for (const { voice, from, to } of heardOf(plan, c.id)) {
    const left = Math.max(first, Math.floor(x0 + (from - begins) * ppf));
    // They come in the order they begin to sound: from here on all are past the last column.
    if (left >= end) break;
    const right = Math.min(end, Math.ceil(x0 + (to - begins) * ppf));
    if (right <= left) continue;
    const asset = voice.clip.assetId ? p.assets[voice.clip.assetId] : undefined;
    const wave = asset ? waveOf(asset) : null;
    if (!wave) continue;
    const { start } = voice.clip;
    for (let x = left; x < right; x++) {
      const a = Math.max(from, frameAt(x));
      const b = Math.min(to, frameAt(x + 1));
      if (b <= a) continue;
      const i = x - first;
      const peak = peakOver(voice.clip, p, a - start, b - start, wave);
      if (peak > 0) {
        const heard = peak * gainAt(plan, voice, (a + b) / 2, fps);
        if (heard > peaks[i]) peaks[i] = heard;
      }
      if (!wave.done) {
        const at = voice.clip.reverse ? voice.clip.duration - (a - start) : b - start;
        if (mediaAt(voice.clip, at, p) > wave.loaded) pending[i] = 1;
      }
    }
  }
  return { peaks, pending };
}
