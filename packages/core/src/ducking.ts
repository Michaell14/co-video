/**
 * Music that goes down while somebody speaks.
 *
 * Nothing here listens while a project plays. A file is listened to once, which gives the seconds
 * of it in which somebody speaks (`VoiceMeter`), and from those and the plan of the mixer comes the
 * line of the gain of every track that goes down (`duckingOf`). So the music is down before the
 * first word, it knows how long a pause will be, and it is the same wherever playing begins, in an
 * export too.
 *
 * Whether somebody speaks in a file is decided by its pitch as well as by its level: a voice comes
 * round again a hundred times a second and more, while water, wind, traffic and clapping do not.
 * It takes a drum loop or a song for speech all the same. So it only says where in the sound of a
 * track that a person has marked somebody speaks. Which track that is, it only says where nobody is
 * heard on the one that was taken for it (`heardInstead`).
 */
import { clipGainAt, gainBreakpoints } from './frame';
import { RUNG_OUT } from './loudness';
import {
  type AudioBus,
  type AudioPlan,
  type AudioSend,
  type AudioVoice,
  audioPlan,
  canSound,
  piecesOf,
} from './mixdown';
import { clipsOnTrack, frameOfMedia, mediaAt, sourceSpan, tracksOf } from './query';
import { fpsOf } from './time';
import { type Line, trackVolumeAt } from './trackLine';
import type { Clip, ID, Project, Track, TrackDuck } from './types';
import { dbToGain, memoByRef } from './util';

/** Where somebody speaks in a file: seconds of its sound, on the axis of a clip's `sourceIn`, in order. */
export type Spans = readonly (readonly [from: number, to: number])[];

/** What has been found out about files so far. */
export interface Hearing {
  /** The spans of a file; null while nothing is known of it yet. */
  of(assetId: ID): Spans | null;
  /** Another number whenever `of` can answer something else than before. */
  readonly version: number;
}

// ─────────────────────────────────────────────────────────────── a voice ──

/** Seconds from one look at the sound to the next: from one of the `VoiceNotes` to the one after it. */
export const VOICE_HOP = 0.02;
const HOP = VOICE_HOP;
/** Samples a second at which the pitch is looked for: a voice's lowest overtones are all it takes. */
const PITCH_RATE = 4000;
/** Seconds of sound that are compared with what comes a little later. */
const WINDOW = 0.04;
/** The pitches a voice speaks at, in turns a second, from the deepest man to a child. */
const DEEPEST = 70;
const HIGHEST = 400;
/** How much of the sound has to come round again for it to count as a voice: 0 to 1. */
export const VOICED = 0.65;
/** dB. What is quieter is not looked at for how loud the voice of a file is. */
const FAINT = -70;
/** dB. The least there can be of speech, and how far below its loud places it still counts. */
const LEAST = -60;
const UNDER = 25;
/** A word has a vowel of some length, and most of what lies between two vowels has a pitch as well. */
const LEAST_HOPS = 4;
const LEAST_SHARE = 0.25;
/** Seconds between two words that are one stretch of speech. */
const JOIN = 0.3;
/** How many hops before the first vowel and after the last one a word can reach. */
const GROW = 10;

/** A second-order filter that goes on from one block to the next. */
class Filter {
  private readonly b0: number;
  private readonly b1: number;
  private readonly a1: number;
  private readonly a2: number;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  /** Lets through what is above `hz`, or what is below it. A pitch the rate cannot hold is held to what it can. */
  constructor(type: 'high' | 'low', hz: number, rate: number) {
    const w = (2 * Math.PI * Math.min(hz, rate * 0.45)) / rate;
    const c = Math.cos(w);
    const alpha = Math.sin(w) / Math.SQRT2;
    const a0 = 1 + alpha;
    this.b0 = (type === 'high' ? 1 + c : 1 - c) / 2 / a0;
    this.b1 = (type === 'high' ? -(1 + c) : 1 - c) / a0;
    this.a1 = (-2 * c) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  next(x: number): number {
    let y = this.b0 * (x + this.x2) + this.b1 * this.x1 - this.a1 * this.y1 - this.a2 * this.y2;
    if (y < RUNG_OUT && y > -RUNG_OUT) y = 0;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

/** What `VoiceMeter` notes down of a sound, one number for every fiftieth of a second. */
export interface VoiceNotes {
  /** How loud it is in the pitches of a voice, in dB. */
  levels: ArrayLike<number>;
  /** How much of it comes round again at the pitch of a voice: 0 for noise, 1 for a tone. */
  pitches: ArrayLike<number>;
  /** How loud it is above them, in dB: an s, a breath, and little of a hum or a fan. */
  airs?: ArrayLike<number>;
}

/**
 * Listens to a sound, given block by block, for where somebody speaks in it. It keeps a hundred
 * numbers for a second of sound and nothing of the sound itself.
 */
export class VoiceMeter {
  private readonly levels: number[] = [];
  private readonly airs: number[] = [];
  private readonly pitches: number[] = [];
  /** Per channel, for its level in the band of a voice. */
  private readonly bands: [Filter, Filter][];
  /** All channels together, for the pitch. */
  private readonly toned: Filter[];
  private count = 0;
  private energy = 0;
  private air = 0;
  /** The sample at which the hop under way ends. */
  private ends: number;
  /** The sound for the pitch, brought down to `PITCH_RATE` or so: the last of it, from its sample `gone` on. */
  private readonly every: number;
  private readonly rate: number;
  private readonly tone = new Float64Array(8192);
  private have = 0;
  private gone = 0;
  private readonly window: number;
  private readonly shortest: number;
  private readonly longest: number;

  constructor(
    readonly sampleRate: number,
    readonly channels: number,
  ) {
    this.bands = Array.from({ length: channels }, () => [
      new Filter('high', 200, sampleRate),
      new Filter('low', 4000, sampleRate),
    ]);
    this.toned = [
      new Filter('high', 100, sampleRate),
      new Filter('low', 900, sampleRate),
      new Filter('low', 900, sampleRate),
    ];
    this.ends = Math.round(HOP * sampleRate);
    this.every = Math.max(1, Math.floor(sampleRate / PITCH_RATE));
    this.rate = sampleRate / this.every;
    this.window = Math.round(WINDOW * this.rate);
    this.shortest = Math.floor(this.rate / HIGHEST);
    this.longest = Math.ceil(this.rate / DEEPEST);
  }

  /** Feed planar samples: one Float32Array per channel, all the same length. */
  push(planes: readonly Float32Array[]): void {
    const chans = Math.min(this.channels, planes.length);
    const n = planes[0]?.length ?? 0;
    const [low, mid, high] = this.toned;
    for (let i = 0; i < n; i++) {
      let all = 0;
      for (let c = 0; c < chans; c++) {
        // A sample that is no number would stay in the filters for good.
        const x = planes[c][i] - planes[c][i] === 0 ? planes[c][i] : 0;
        all += x;
        const above = this.bands[c][0].next(x);
        const y = this.bands[c][1].next(above);
        this.energy += y * y;
        this.air += (above - y) * (above - y);
      }
      const y = high.next(mid.next(low.next(all / chans)));
      if (this.count % this.every === 0) {
        if (this.have === this.tone.length) this.makeRoom();
        this.tone[this.have++] = y;
      }
      if (++this.count === this.ends) this.step(chans);
    }
    this.listen(false);
  }

  /** One hop is full. */
  private step(chans: number): void {
    const begun = Math.round(this.levels.length * HOP * this.sampleRate);
    const long = Math.max(1, this.ends - begun);
    this.levels.push(10 * Math.log10(this.energy / long / chans + 1e-12));
    this.airs.push(10 * Math.log10(this.air / long / chans + 1e-12));
    this.energy = this.air = 0;
    this.ends = Math.round((this.levels.length + 1) * HOP * this.sampleRate);
  }

  /** Let go of the sound that every hop has been listened to in. */
  private makeRoom(): void {
    this.listen(false);
    const from = Math.min(this.have, Math.max(0, this.placeOf(this.pitches.length) - this.gone));
    this.tone.copyWithin(0, from, this.have);
    this.have -= from;
    this.gone += from;
  }

  /** The sample of `tone`, counted from the beginning of the sound, at which the look of a hop begins. */
  private placeOf(hop: number): number {
    return Math.max(0, Math.round((hop + 0.5) * HOP * this.rate - (this.window + this.longest) / 2));
  }

  /** Look for the pitch of every hop there is enough sound for, and at the `end` of all that there are. */
  private listen(end: boolean): void {
    const needs = this.window + this.longest;
    for (;;) {
      const hop = this.pitches.length;
      const at = this.placeOf(hop) - this.gone;
      if (at + needs < this.have) this.pitches.push(this.pitchAt(at));
      else if (end && hop < this.levels.length) this.pitches.push(0);
      else return;
    }
  }

  /** How alike the sound from `at` on and the sound a turn of a voice later are, at the turn at which they are most. */
  private pitchAt(at: number): number {
    const { tone, window, shortest, longest } = this;
    let own = 0;
    for (let i = 0; i < window; i++) own += tone[at + i] * tone[at + i];
    if (own < 1e-9) return 0;
    let later = 0;
    for (let i = 0; i < window; i++) later += tone[at + shortest + i] ** 2;
    let best = 0;
    for (let turn = shortest; turn <= longest; turn++) {
      let both = 0;
      for (let i = 0; i < window; i++) both += tone[at + i] * tone[at + turn + i];
      const alike = both / Math.sqrt(own * later + 1e-20);
      if (alike > best) best = alike;
      later += tone[at + turn + window] ** 2 - tone[at + turn] ** 2;
    }
    return best;
  }

  /** What has been noted down, once the sound is at its end. */
  notes(): VoiceNotes {
    this.listen(true);
    return { levels: this.levels, pitches: this.pitches, airs: this.airs };
  }

  /** Where somebody speaks in the sound, once it is at its end. */
  spans(): Spans {
    return speechIn(this.notes());
  }
}

/** Where somebody speaks, by the notes a `VoiceMeter` took. */
export function speechIn({ levels, pitches }: VoiceNotes): Spans {
  const n = Math.min(levels.length, pitches.length);
  const own: number[] = [];
  for (let i = 0; i < n; i++) if (pitches[i] >= VOICED && levels[i] > FAINT) own.push(levels[i]);
  if (own.length < 5) return [];
  own.sort((a, b) => a - b);
  // How loud the voice of this file is, by its own loud places: a long shot in which somebody says
  // three words is measured by those words, and not by all that is heard around them.
  const loud = own[Math.min(own.length - 1, Math.floor(0.95 * own.length))];
  const on = Math.max(LEAST, loud - UNDER);
  const voiced = (i: number): boolean => pitches[i] >= VOICED && levels[i] >= on;
  /** Vowels that belong together: the first and the last hop, and how many of them have a pitch. */
  const words: { first: number; last: number; voiced: number }[] = [];
  for (let i = 0; i < n; i++) {
    if (!voiced(i)) continue;
    let last = i;
    while (last + 1 < n && voiced(last + 1)) last++;
    const word = words[words.length - 1];
    if (word && (i - word.last - 1) * HOP < JOIN) {
      word.last = last;
      word.voiced += last - i + 1;
    } else words.push({ first: i, last, voiced: last - i + 1 });
    i = last;
  }
  const spans: [number, number][] = [];
  for (const word of words) {
    let { first, last } = word;
    if (word.voiced < LEAST_HOPS || word.voiced / (last - first + 1) < LEAST_SHARE) continue;
    // The s and the t at its ends have no pitch, and are as loud as any of it.
    for (let k = 0; k < GROW && first > 0 && levels[first - 1] >= on; k++) first--;
    for (let k = 0; k < GROW && last + 1 < n && levels[last + 1] >= on; k++) last++;
    const [from, to] = [first * HOP, (last + 1) * HOP];
    const before = spans[spans.length - 1];
    if (before && from - before[1] < JOIN) before[1] = Math.max(before[1], to);
    else spans.push([from, to]);
  }
  return spans;
}

// ───────────────────────────────────────────────────────────────── dips ──

/** Seconds of the timeline that is played in which a track is down all the way. */
export interface Dip {
  from: number;
  to: number;
}

/** Seconds the music is down before the first word and after the last one. */
const BEFORE = 0.08;
const AFTER = 0.16;
/** Seconds the music has to be back at its level for, or it does not come back between two sentences. */
const STAY = 0.5;
/** dB. Of a voice that reaches the track no louder than this nobody hears anything, and nothing goes down for it. */
const UNHEARD = -40;
/** Seconds. What a cut has left of a word that is shorter than this is a sound and no word. */
const SCRAP = 0.05;
/** Seconds that going down and coming back take at the least. A gain that jumps clicks. */
const QUICKEST = 0.005;

/** Something a voice passes on its way out: how loud it lets it be at a frame, and where that changes its slope. */
interface Stage {
  at(frame: number): number;
  /** In order, in frames of the timeline that is played. */
  bends: readonly number[];
}

const stageOfClip = memoByRef((c: Clip): Stage => ({
  at: (frame) => clipGainAt(c, frame - c.start),
  bends: gainBreakpoints(c).map((f) => f + c.start),
}));

function stageOfTrack({ track, by }: AudioBus, fps: number): Stage {
  if (!track.volumeKeys?.length) {
    const gain = dbToGain(track.volume);
    return { at: () => gain, bends: [] };
  }
  return {
    at: (frame) => dbToGain(trackVolumeAt(track, (frame - by) / fps)),
    bends: track.volumeKeys.map((k) => k.t * fps + by),
  };
}

/** The first index from 0 to `n` for which `past` holds, given that it holds from one on. */
function firstWhere(n: number, past: (i: number) => boolean): number {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (past(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** The compound clip a bus plays into, piece by piece where it was cut. */
function stageOfPieces(pieces: readonly AudioSend[]): Stage {
  return {
    at: (frame) => {
      const piece = pieces[firstWhere(pieces.length, (i) => pieces[i].to > frame)];
      return piece && piece.from <= frame ? stageOfClip(piece.clip).at(frame) : 0;
    },
    bends: pieces
      .flatMap((piece) => [piece.from, ...stageOfClip(piece.clip).bends, piece.to])
      .sort((a, b) => a - b),
  };
}

/** What a plan says of the ways out of it, worked out once for all the tracks that go down. */
interface Ways {
  buses: Map<string, AudioBus>;
  /** By the key of a bus: what its sound passes up to the compound clip it is a track of, and on from there. */
  stages: Map<string, { track: Stage; into: Stage | null }>;
  /** By the key of a bus: the bus its compound clip is on; null on the timeline itself. */
  next(bus: AudioBus): AudioBus | null;
}

const waysOf = memoByRef((plan: AudioPlan): Ways => {
  const buses = new Map(plan.buses.map((b): [string, AudioBus] => [b.key, b]));
  return {
    buses,
    stages: new Map(),
    next: (bus) => (bus.into === null ? null : (buses.get(piecesOf(plan, bus.into)[0]?.into ?? '') ?? null)),
  };
});

/**
 * The buses the sound of `voice` passes up to the timeline the track `target` is on, when it is
 * speech for that track, or null.
 *
 * It is when its own track is marked, or when nobody has marked a track of its sequence and the
 * compound clip it is inside is speech by the same rule. So a compound clip on a track somebody
 * speaks on counts as a whole, unless tracks inside it are marked: then those count, wherever the
 * compound clip lies. What is heard on the track itself lowers nothing.
 */
function speaksFor(ways: Ways, voice: AudioVoice, target: AudioBus): AudioBus[] | null {
  const way: AudioBus[] = [];
  let counts: boolean | null = null;
  for (let bus = ways.buses.get(voice.bus) ?? null; bus && way.length < 64; bus = ways.next(bus)) {
    if (bus.key === target.key) return null;
    way.push(bus);
    if (counts === null && bus.marked) counts = bus.track.speech;
    if (bus.into === target.into) return counts ? way : null;
  }
  return null;
}

/**
 * Cut `[from, to)` where one of the stages bends, and leave out what is too quiet to be heard. A
 * voice that comes up slowly is heard from where it is loud enough: between two bends that is one
 * place at the most in each half, as good as always, and it is looked for there.
 */
function heardParts(
  from: number,
  to: number,
  stages: readonly Stage[],
  add: (from: number, to: number) => void,
): void {
  const cuts = [from];
  for (const { bends } of stages)
    for (let i = firstWhere(bends.length, (k) => bends[k] > from); i < bends.length && bends[i] < to; i++)
      cuts.push(bends[i]);
  cuts.sort((a, b) => a - b).push(to);
  const least = 10 ** (UNHEARD / 20);
  const heard = (frame: number): boolean => {
    let gain = 1;
    for (const stage of stages) gain *= stage.at(frame);
    return gain >= least;
  };
  /** Where, between two places of which one is heard and the other is not, that changes: to a thousandth of a frame. */
  const between = (a: number, b: number): number => {
    const first = heard(a);
    while (b - a > 1e-3) {
      const middle = (a + b) / 2;
      if (heard(middle) === first) a = middle;
      else b = middle;
    }
    return (a + b) / 2;
  };
  for (let i = 1; i < cuts.length; i++) {
    const [a, b] = [cuts[i - 1], cuts[i]];
    if (b - a < 1e-6) continue;
    // Just inside the two ends: at a bend itself a gain may jump.
    const inside = Math.min(1e-3, (b - a) / 4);
    const places = [a + inside, (a + b) / 2, b - inside];
    const said = places.map(heard);
    let start = said[0] ? a : null;
    for (let k = 1; k < places.length; k++) {
      if (said[k] === said[k - 1]) continue;
      const turn = between(places[k - 1], places[k]);
      if (start !== null) add(start, turn);
      start = said[k] ? turn : null;
    }
    if (start !== null) add(start, b);
  }
}

/** The files somebody may speak in for the track `target`, each with the voices that play it. */
function* speakers(plan: AudioPlan, target: AudioBus): Generator<[AudioVoice, AudioBus[]]> {
  const ways = waysOf(plan);
  for (const voice of plan.voices) {
    const way = speaksFor(ways, voice, target);
    if (way) yield [voice, way];
  }
}

/** Where the track of `bus` is down all the way, by what is known of the files of those who speak. */
export function duckDips(p: Project, bus: AudioBus, heard: Hearing): readonly Dip[] {
  const { duck } = bus.track;
  if (!duck?.enabled) return [];
  const plan = audioPlan(p);
  const ways = waysOf(plan);
  const fps = fpsOf(p.settings);
  const parts: [number, number][] = [];
  const add = (from: number, to: number): void => void parts.push([from / fps, to / fps]);
  for (const [voice, way] of speakers(plan, bus)) {
    const c = voice.clip;
    const spans = heard.of(c.assetId as ID);
    if (!spans?.length) continue;
    const stages = [stageOfClip(c)];
    for (const b of way) {
      let own = ways.stages.get(b.key);
      if (!own) {
        const into = b.into === null ? null : stageOfPieces(piecesOf(plan, b.into));
        ways.stages.set(b.key, (own = { track: stageOfTrack(b, fps), into }));
      }
      stages.push(own.track);
      // The last is on the timeline the music is on: from there on both take the same way.
      if (b !== way[way.length - 1] && own.into) stages.push(own.into);
    }
    // A freeze sounds of nothing. Of the spans only those are looked at that the clip plays.
    if (c.freeze) continue;
    const end = mediaAt(c, c.duration, p);
    for (let i = firstWhere(spans.length, (k) => spans[k][1] > c.sourceIn); i < spans.length; i++) {
      if (spans[i][0] >= end) break;
      let a = frameOfMedia(c, spans[i][0], p);
      let b = frameOfMedia(c, spans[i][1], p);
      if (c.reverse) [a, b] = [c.duration - b, c.duration - a];
      const from = Math.max(c.start + a, voice.from);
      const to = Math.min(c.start + b, voice.to);
      if (to > from) heardParts(from, to, stages, add);
    }
  }
  parts.sort((x, y) => x[0] - y[0]);
  // What goes on from one clip to the next is one piece, however often it was cut.
  const words: [number, number][] = [];
  for (const [from, to] of parts) {
    const last = words[words.length - 1];
    if (last && from <= last[1] + 1e-4) last[1] = Math.max(last[1], to);
    else words.push([from, to]);
  }
  const dips: Dip[] = [];
  for (const [a, b] of words) {
    if (b - a < SCRAP) continue;
    const from = a - BEFORE;
    const to = b + AFTER;
    const last = dips[dips.length - 1];
    if (last && from - last.to < duck.down + duck.up + STAY) last.to = Math.max(last.to, to);
    else dips.push({ from, to });
  }
  return dips;
}

/** The level of a track that is down over `dips`: straight in dB from its own level down and back. */
export function duckLine(dips: readonly Dip[], duck: TrackDuck): Line {
  const down = Math.max(QUICKEST, duck.down);
  const up = Math.max(QUICKEST, duck.up);
  const { amount } = duck;
  return {
    marks: dips.flatMap(({ from, to }) => [from - down, from, to, to + up]),
    at(sec) {
      const dip = dips[firstWhere(dips.length, (i) => dips[i].to + up > sec)];
      if (!dip || sec <= dip.from - down) return 0;
      if (sec < dip.from) return (amount * (sec - dip.from + down)) / down;
      return sec > dip.to ? amount * (1 - (sec - dip.to) / up) : amount;
    },
  };
}

/** A track that goes down: where it does, and the line of its gain. */
export interface Ducking {
  dips: readonly Dip[];
  line: Line;
}

const duckings = new WeakMap<AudioPlan, { version: number; heard: Hearing; by: Map<string, Ducking> }>();
/** What was worked out last for the tracks that go down in one way: see `duckingOf`. */
const kept = new WeakMap<TrackDuck, Ducking[]>();
const KEPT = 8;

const sameDips = (a: readonly Dip[], b: readonly Dip[]): boolean =>
  a.length === b.length && a.every((dip, i) => dip.from === b[i].from && dip.to === b[i].to);

/**
 * Where the track of the plan's bus `bus` goes down, and the line of its gain; null for a track that
 * does not. For drawing as well as for the mixer.
 *
 * The same objects for as long as nothing has changed that moves the line, from one project to the
 * next: the mixer writes a gain anew when the line is another one.
 */
export function duckingOf(p: Project, bus: AudioBus, heard: Hearing): Ducking | null {
  const { duck } = bus.track;
  if (!duck?.enabled) return null;
  const plan = audioPlan(p);
  let known = duckings.get(plan);
  if (!known || known.version !== heard.version || known.heard !== heard)
    duckings.set(plan, (known = { version: heard.version, heard, by: new Map() }));
  let ducking = known.by.get(bus.key);
  if (!ducking) {
    const dips = duckDips(p, bus, heard);
    let before = kept.get(duck);
    if (!before) kept.set(duck, (before = []));
    ducking = before.find((d) => sameDips(d.dips, dips));
    if (!ducking) {
      before.unshift((ducking = { dips, line: duckLine(dips, duck) }));
      before.length = Math.min(before.length, KEPT);
    }
    known.by.set(bus.key, ducking);
  }
  return ducking;
}

/** The same for a track of the timeline `p` shows, by its id. */
export function duckingOnTrack(p: Project, trackId: ID, heard: Hearing): Ducking | null {
  const bus = audioPlan(p).buses.find((b) => b.key === trackId);
  return bus ? duckingOf(p, bus, heard) : null;
}

/** The files that have to be listened to for the tracks of `p` that go down, those inside compound clips too. */
export function speechFiles(p: Project): ID[] {
  const plan = audioPlan(p);
  const files = new Set<ID>();
  for (const bus of plan.buses) {
    if (!bus.track.duck?.enabled) continue;
    for (const [voice] of speakers(plan, bus))
      if (!voice.clip.freeze && Object.hasOwn(p.assets, voice.clip.assetId as ID))
        files.add(voice.clip.assetId as ID);
  }
  return [...files];
}

/** The files whose noise has to be known for the clips of `p` with Clear voice, those inside compound clips too. */
export function clearVoiceFiles(p: Project): ID[] {
  const files = new Set<ID>();
  for (const { clip } of audioPlan(p).voices)
    if (clip.clearVoice > 0 && !clip.freeze && Object.hasOwn(p.assets, clip.assetId as ID))
      files.add(clip.assetId as ID);
  return [...files];
}

// ─────────────────────────────────────────────────────────── who speaks ──

/** What a recording made with the microphone button is called. */
const RECORDED = /^Voiceover \d+\.wav$/;

/** Whether the sound of a clip was recorded with the microphone button. */
export const recordedHere = (p: Project, c: Clip): boolean =>
  !!c.assetId && RECORDED.test(p.assets[c.assetId]?.name ?? '');

/** The audio tracks of the timeline `p` shows that have a clip that can sound. */
export const soundTracks = (p: Project): Track[] =>
  tracksOf(p).audio.filter((t) => clipsOnTrack(p, t.id).some(canSound));

/** What is known already of where somebody speaks in the files. Nobody is made to listen for it. */
export interface KnownSpeech {
  /** The spans of a file; null where it has not been listened to. */
  known(assetId: ID): Spans | null;
}

/** On a track on which somebody is heard for no more than this share of its sound, nobody speaks. */
const HARDLY = 0.02;
/** One on which somebody is heard so much less than on another is not the one with the voice. */
const MUCH_LESS = 0.25;

/** The share of the sound on a track in which somebody is heard; null while not all of it has been listened to. */
export function spokenShare(p: Project, trackId: ID, heard: KnownSpeech): number | null {
  let sound = 0;
  let spoken = 0;
  for (const c of clipsOnTrack(p, trackId).filter(canSound)) {
    const spans = c.assetId ? heard.known(c.assetId) : null;
    if (!spans) return null;
    const { in: a, out: b } = sourceSpan(c, p);
    const [from, to] = [Math.min(a, b), Math.max(a, b)];
    sound += to - from;
    for (const [x, y] of spans) spoken += Math.max(0, Math.min(y, to) - Math.max(x, from));
  }
  return sound ? spoken / sound : 0;
}

/** Whether nobody is heard on any of these tracks, as far as is known. */
export const nobodyOn = (p: Project, trackIds: readonly ID[], heard: KnownSpeech): boolean =>
  trackIds.every((id) => {
    const share = spokenShare(p, id, heard);
    return share !== null && share <= HARDLY;
  });

/**
 * The track somebody is heard on where nobody is on those that were taken for it, `taken`: beside shots
 * with the sound of a street lies a voice that was recorded apart. A song is heard as a voice too, but from
 * its beginning to its end, while whoever speaks stops for breath: of several it is the one with more rests.
 */
function heardInstead(p: Project, taken: readonly Track[], tracks: readonly Track[], heard: KnownSpeech) {
  const ids = taken.map((t) => t.id);
  if (!nobodyOn(p, ids, heard)) return [];
  const others = tracks
    .filter((t) => !ids.includes(t.id) && !t.duck?.enabled)
    .map((t) => ({ t, share: spokenShare(p, t.id, heard) ?? 0 }));
  const most = Math.max(HARDLY, ...others.map((o) => o.share));
  const speaking = others.filter((o) => o.share > HARDLY && o.share >= most * MUCH_LESS);
  return speaking.length ? [speaking.reduce((a, b) => (b.share < a.share ? b : a)).t] : [];
}

/**
 * Those of `tracks` somebody most likely speaks on: the ones that are marked, else the ones with a
 * recording made here, else the ones with the sound of a camera, which is linked to its picture.
 * Listening alone takes a drum loop for speech, so what has been `heard` only counts where it says that
 * nobody speaks on those: then it is the track somebody is heard on.
 */
function likely(p: Project, tracks: readonly Track[], heard?: KnownSpeech): Track[] {
  const pictures = new Set<ID>();
  for (const c of Object.values(p.clips)) if (c.type !== 'audio' && c.linkId) pictures.add(c.linkId);
  const has = (t: Track, of: (c: Clip) => boolean): boolean =>
    clipsOnTrack(p, t.id).some((c) => canSound(c) && of(c));
  const rules: ((t: Track) => boolean)[] = [
    (t) => t.speech,
    (t) => has(t, (c) => recordedHere(p, c)),
    (t) => has(t, (c) => !!c.linkId && pictures.has(c.linkId)),
  ];
  const marked = tracks.filter(rules[0]);
  if (marked.length) return marked;
  const taken = rules.map((rule) => tracks.filter(rule)).find((found) => found.length) ?? [];
  const instead = heard && taken.length ? heardInstead(p, taken, tracks, heard) : [];
  return instead.length ? instead : taken;
}

/**
 * The tracks for which `trackId` would go down: of the other audio tracks of its timeline those
 * that are marked, or while none is, the ones somebody most likely speaks on. `heard` is what has been
 * listened to already.
 */
export const speechGuess = (p: Project, trackId: ID, heard?: KnownSpeech): ID[] =>
  likely(
    p,
    soundTracks(p).filter((t) => t.id !== trackId),
    heard,
  ).map((t) => t.id);

/** What the one press "Lower the music while somebody speaks" comes to on a track. */
export type DuckPress =
  | {
      /** The tracks that go down from now on. */
      duck: ID[];
      /** The tracks somebody speaks on: those that are not marked yet are to be. */
      speech: ID[];
    }
  | {
      /**
       * `alone`: no other track has any sound. `speaks`: somebody speaks on this one, and no other
       * track has any sound. `nobody`: there is no telling on which of the others somebody speaks.
       */
      refused: 'alone' | 'speaks' | 'nobody';
    };

/**
 * What the one press does on the track `trackId`. Pressed on the music, that goes down for those
 * who speak. Pressed on the track of the person who speaks, the others go down for that one.
 */
export function duckPress(p: Project, trackId: ID, heard?: KnownSpeech): DuckPress {
  const all = soundTracks(p);
  const others = all.filter((t) => t.id !== trackId);
  if (!others.length) return { refused: p.tracks[trackId]?.speech ? 'speaks' : 'alone' };
  const speaking = likely(p, all, heard);
  // The one that was pressed is the one that is meant, whoever else may speak on other tracks.
  if (speaking.some((t) => t.id === trackId)) {
    const music = others.filter((t) => !speaking.includes(t));
    if (music.length) return { duck: music.map((t) => t.id), speech: [trackId] };
  }
  const speech = speechGuess(p, trackId, heard);
  return speech.length ? { duck: [trackId], speech } : { refused: 'nobody' };
}
