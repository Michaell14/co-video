/**
 * The audio mixer graph, built identically on a live AudioContext (preview) and on an
 * OfflineAudioContext (export) so what you hear is what you deliver.
 *
 *   clip voice:  buffer sources ─► gain (volume · fades · keyframes) ─► pan ─┐
 *   track:       ◄──────────────────────────────────────────────────────────┘
 *                input ─► [3-band EQ] ─► [compressor ─► make-up] ─► [duck] ─► fader ─► pan ─► meter ─► master
 *
 * `duck` is there on a track that goes down while somebody speaks. It lies behind the compressor, which
 * would work against it, and before the fader, so that the track's meter shows what is heard. Its gain
 * and that of a fader with volume points are lines written beforehand (see `follow`).
 *
 * In a preview the master is the project's fader, the limiter and the volume somebody listens at
 * (`master.ts`). An offline mix ends with the sum of the tracks: whoever wants the finished sound
 * passes it through a `MasterChain`, as an export does (`mastered.ts`).
 *
 * What is built is the project's plan (`audioPlan`): a voice for each of its voices, a track for
 * each bus, and everything is kept by the plan's keys. A compound clip plays the clips of its
 * sequence as voices of their own, through tracks that are that clip's own, into the track it is on:
 *
 *   clip voice ─► track of the compound clip ─► gain (the compound clip's volume · fades ·
 *   keyframes) ─► [pan] ─► input of the track the compound clip is on
 *
 * Compound clips that continue one another on a track (the pieces of one that was cut) are a run in
 * the plan, and play their sequence once: the voices and the tracks are those of the run, and each
 * track plays into the gain of every piece (of every one that is anywhere near what plays: see
 * `PIECES_WITHIN`). A piece's gain is at nothing outside the piece's own frames, so at any moment
 * the sound goes on through one piece only, and an EQ or a compressor inside never hears of the cut.
 *
 * In a preview a compound clip has its gain and its tracks only while it is that near itself: what
 * was played elsewhere on the timeline is let go of, and made again when it comes near.
 */
import type { WrappedAudioBuffer } from 'mediabunny';
import {
  animated,
  audibleTracks,
  audioPlan,
  clearVoiceFiles,
  clipEnd,
  clipGainAt,
  dbToGain,
  deepEqual,
  duckingOf,
  framesToSeconds,
  gainBreakpoints,
  memoByRef,
  piecesOf,
  rampKey,
  sourcePerFrame,
  timeMap,
  trackLine,
  tracksOf,
  type AudioBus,
  type AudioPlan,
  type AudioSend,
  type AudioVoice,
  type Clip,
  type Line,
  type MasterReading,
  type Project,
  type Track,
} from '@tandem/core';
import { describeCause } from '../media/cause';
import type { MediaFault, MediaLibrary } from '../media/library';
import { ConnectionLost, type Patience } from '../media/patience';
import { Ways, gainOf, keysOf } from './automation';
import { Cleaned, cleanAhead } from './clean';
import { Master } from './master';
import type { NoisePrint } from './noise';
import { warm, type OffPage, type Warming } from './offpage';
import { FULL_KERNEL_STEP, Resampler, resampleReach, type Resampled } from './resample';
import { Retimed, isFollowed, type Sounding } from './retimed';
import { Sound, soundEnd, type SoundTrouble } from './sound';
import type { Listener } from './speech';

/** How long a voice waits before asking again for media that is not available yet. */
const RETRY_MS = 2000;
/** In samples: far more than the rounding noise of a time computed in seconds, far less than a sample. */
const HALF_SAMPLE_BIAS = 1e-4;
/** A preview's mixer gives way to the rest of the page after scheduling for this long at a stretch. */
const SLICE_MS = 6;
/**
 * How far from what plays (seconds of timeline, to either side) a piece of a run may lie and still
 * have its gain in the mix. Every piece of a run takes the sound of all its tracks all the time, so
 * each one costs a preview a little of every moment and an export a little of every chunk, whether
 * it is heard then or not. A film that is one compound clip cut at every shot has a thousand, and
 * those near the place that plays are all that matter there. It is far more than a preview
 * schedules ahead, so a piece is in place long before it is heard.
 *
 * A preview holds every compound clip to that, with the tracks inside it: an EQ and a compressor go
 * on working on silence, and whoever has listened here and there in a long film would have those of
 * every place at work at once. It is also far more than a compressor or an EQ takes to ring out.
 */
const PIECES_WITHIN = 30;
/** How many seconds of timeline a preview plays before it looks anew what is that near. */
const PIECES_EVERY = 5;
/**
 * How far ahead of what plays (seconds of timeline) a preview writes the lines of its gains, and with
 * how much left it writes on. A film of an hour in which somebody speaks all the time has tens of
 * thousands of ways to write for every track that goes down, and most jumps come long before its end.
 */
const LINES_AHEAD = 60;
const LINES_LEFT = 30;
/** Seconds in which a gain glides to another line while it plays, so that nothing clicks. */
const LINE_GLIDE = 0.03;
/**
 * Seconds in which a preview takes down what plays, where it stops, jumps or comes to its end, and
 * brings up a sound that it comes into in the middle. Cut off at once, all of it would click.
 */
const SOFT = 0.005;
/**
 * Seconds in which a sound that breaks off is taken down before it does (see `AudioPlan.stops`), in
 * the preview and in every export alike. Long enough for the end not to click, and too short for
 * anybody to hear that it goes down.
 */
const SOFT_END = 0.005;
/**
 * Seconds in which a voice goes down before a cut, and as many in which it comes up after one (see
 * `AudioPlan.softIn`). It is over sooner than the end of a sound, because a word can begin right behind it.
 */
const SOFT_CUT = 0.003;
/** The samples a browser works on at a time. */
const BLOCK = 128;
/**
 * A voice of a preview is late when it begins, by what it takes to open its file and to start a
 * decoder, and after the page was held up. A decoder that works at its own pace has made up for
 * that at once. One that is still behind the playhead this long (seconds) after it was first seen
 * to be may be kept back by the page (see `leftBehind`).
 */
const KEPT_BACK = 0.15;
/** For so long (seconds) after its first sound came nothing can be said of how a decoder gets on. */
const JUST_BEGUN = 0.04;
/**
 * For so long (seconds) a page has to be found short of turns, at every look, before a voice is
 * taken from a decoder that has given nothing yet: one that is busy for a moment only, as a play
 * begins, has the turns soon enough that its decoder needs to give its first.
 */
const UNHEARD = 1;
/**
 * How many turns a page has in the time that a voice is watched, at the least, that is not short
 * of them. A decoder in the page gives one packet a turn, about 20 ms of sound: with fewer turns
 * than this it hardly gains on the playhead.
 */
const TURNS = 20;
/** Something other than the sound keeps a page that has no turn for the mixer for this long (ms). */
const HELD_MS = 8;
/** A voice that gains on the playhead is left to it if it makes up for all in this many times as long. */
const SOON = 10;
/**
 * And if it gains this many times as fast as it plays, however much it has to make up for. That is
 * a decoder at work, not one kept from it: one that waits for every turn of a page that draws gives
 * little more than is heard meanwhile, and to begin anew would only be to read all of it again.
 */
const FAST = 10;

/** An audio clip that could not be mixed as asked. */
export interface AudioProblem {
  /**
   * The clip of the timeline being played that is without the sound. For a clip inside a compound
   * clip that is the compound clip on the timeline, not the clip whose file it is.
   */
  clipId: string;
  /**
   * For a clip inside a compound clip, which one: its key in the project's plan (the ids of the
   * compound clips gone into, then its own, joined by '/'). Not set for a clip of the timeline.
   */
  key?: string;
  assetId: string;
  /**
   * `missing`: the file is neither on this device nor on the server. `unreadable`: it is there but
   * could not be opened. `unreachable`: it is on the server, and a render that does not wait for
   * that for ever could not reach it. `undecodable`: this browser cannot decode its audio.
   * `decode-error`: some or all of it would not decode, as `lost` says.
   */
  reason: MediaFault | 'undecodable' | 'decode-error';
  /**
   * Of a `decode-error`, what the clip is without. `stretch`: a part of its sound, with what
   * follows that part in its place. `rest`: everything from where decoding stopped. `all`: all
   * of what was to be played. An `unreachable` file that was open already is without a `stretch`.
   */
  lost?: SoundTrouble['lost'];
  /** Timeline time (seconds) at which the lost sound begins, where that can be said. */
  at?: number;
  /** What the decoder said, in one line: see `describeCause`. */
  cause?: string;
  /** Of a `decode-error`: the file was cut off, and the rest of its sound is not in it. */
  cut?: true;
}

/**
 * `rate` is the sample rate the file declares for its sound. Decoded buffers carry their own, and
 * once one has been seen `sound.rate` is the rate to go by. `sound` is the file's own, or for a
 * retimed voice the stream made from it (see `Voice.as`). `offPage` is a worker's way to the file.
 */
type OpenAudio = { sound: Sounding; start: number; rate: number; offPage: OffPage | null };

/** Told of each stretch of a clip's sound that could not be decoded. */
type Report = (trouble: SoundTrouble) => void;

/**
 * The buffers of one decode, each placed where the one before it ends. A decoder's buffers follow
 * one another to the sample, but each carries a time of its own that was rounded to a whole sample
 * by itself. Where the decode began between two samples (a container that keeps packet times in
 * milliseconds, sound at 44.1 kHz) the rounding falls now one way and now the other, and a buffer
 * taken at its word leaves a hole of one sample, or lands on the last sample of the one before
 * it: a click either way. So a buffer that claims to start one sample off is moved back by that
 * sample. A real gap in a file is longer, and stays.
 */
async function* inSequence(
  buffers: AsyncGenerator<WrappedAudioBuffer, void, unknown>,
): AsyncGenerator<WrappedAudioBuffer, void, unknown> {
  // Where the buffer that comes next begins: `counted` samples at `rate` after `start`.
  let start = 0;
  let counted = 0;
  let rate = 0;
  for await (const wb of buffers) {
    const { length, sampleRate } = wb.buffer;
    const off = sampleRate === rate ? (wb.timestamp - start) * rate - counted : NaN;
    if (Math.abs(off) < 1.5) {
      counted += length;
      const samples = Math.round(off);
      yield samples === 0 ? wb : { ...wb, timestamp: wb.timestamp - samples / rate };
    } else {
      [start, counted, rate] = [wb.timestamp, length, sampleRate];
      yield wb;
    }
  }
}

/**
 * The sound of a file on the server, for a render that has only so much patience with that: what a
 * read waits for in vain ends it with a `ConnectionLost`.
 */
export class Patiently implements Sounding {
  constructor(
    private readonly sound: Sounding,
    private readonly patience: Patience,
  ) {}

  get rate(): number | null {
    return this.sound.rate;
  }

  async *buffers(
    ...asked: Parameters<Sounding['buffers']>
  ): AsyncGenerator<WrappedAudioBuffer, void, unknown> {
    const buffers = this.sound.buffers(...asked);
    let lost = false;
    try {
      for (;;) {
        const next = await this.patience.during(buffers.next());
        if (next.done) return;
        yield next.value;
      }
    } catch (err) {
      lost = err instanceof ConnectionLost;
      throw err;
    } finally {
      // One that still waits for the server closes when that is back, or with its file.
      const closed = buffers.return().catch(() => {});
      if (!lost) await closed;
    }
  }
}

/**
 * The longest stretch of a file (seconds) that is decoded and kept in one piece for a clip that
 * plays backwards in a render made in chunks: about 115 MB of stereo sound at 48 kHz.
 */
const HELD_BACKWARDS = 300;

/**
 * Whether a buffer that another one follows still sounds at `at`. Buffers that follow one another
 * meet to the sample, but for the rounding of their times: less than half a sample is none.
 */
const reachesBeyond = (wb: WrappedAudioBuffer, at: number): boolean =>
  wb.timestamp + (wb.buffer.length - 0.5) / wb.buffer.sampleRate > at;

/** One clip's sound on its way through a render made in chunks: see `AudioRuns`. */
class Run {
  /** Decoded and still to be asked for, in order. */
  private held: WrappedAudioBuffer[] = [];
  private source: AsyncGenerator<WrappedAudioBuffer, void, unknown> | null = null;
  /**
   * For a clip that plays backwards: the time in its file up to which `held` has what is left for
   * it to play, decoded in one pass. Nothing is held that way while this is `-Infinity`.
   */
  private top = -Infinity;
  /** Whoever is reading now: a decode outlives the chunk that began it. */
  private report: Report | null = null;
  /**
   * The one decode of a clip that plays forwards has stopped for good, and whoever was reading
   * then has been told. No other is started; what it gave before is still handed out.
   */
  private over = false;
  /**
   * Sound of the clip has been handed out: what a later decode cannot give is not all of it. Of
   * the decode that gave it, `Sound` says itself whether what it gave is any of the file's sound.
   */
  private given = false;

  /**
   * The buffers `sound.buffers(from, to)` would give, out of one decode of `[low, high)`, the
   * stretch of the file the render plays for the clip. Forwards, the reads follow one another, and
   * each carries on where the one before stopped; one that does not lie in what that one decoded
   * seeks anew. `again` is where the read after this one may begin: what lies before it is not kept.
   * Backwards, the stretches asked for come in descending order, which no decoder can follow. So
   * the first read decodes everything from `low` up to its own end, beyond which no later one
   * asks, and that is handed out from its end and let go once a read has reached `low`. More than
   * `HELD_BACKWARDS` is too much to keep: reads seek for themselves until what is left to play is
   * no longer than that.
   *
   * The buffers of a stream are in the order of their times but for one place: where the file's
   * sound changes its format, the first ones of the new sound lie before the last ones of the old,
   * and both are heard (see `Retimed.buffers`). So a read that has come to its end among those
   * last ones goes on to see what the new sound has for it.
   *
   * `report` hears of sound that would not decode as it is lost to the clip, which is not always
   * what the decode that met it says of itself. A decoder that has stopped for good on a clip that
   * plays forwards is not started for every chunk that follows: that is heard of once.
   */
  async *read(
    sound: Pick<Sound, 'buffers'>,
    from: number,
    to: number,
    again: number,
    low: number,
    high: number,
    backwards: boolean,
    report: Report,
  ): AsyncGenerator<WrappedAudioBuffer, void, unknown> {
    this.report = report;
    if (backwards) {
      if (to > this.top) {
        await this.end();
        // A read that decodes for itself knows of its own few seconds, and the read after it may
        // fare better: whatever it cannot give is a stretch of the clip. So is what a decode that
        // gives nothing leaves out, once sound of the clip has been handed out.
        const apart = to - low > HELD_BACKWARDS;
        const before = this.given;
        const tell: Report = (trouble) =>
          report(apart || (before && trouble.lost === 'all') ? { ...trouble, lost: 'stretch' } : trouble);
        if (apart) {
          for await (const wb of inSequence(sound.buffers(from, to, tell))) {
            this.given = true;
            yield wb;
          }
          return;
        }
        // Where this decode stops for good, what it gave up to there is still to be played.
        const all: WrappedAudioBuffer[] = [];
        for await (const wb of inSequence(sound.buffers(low, to, tell))) all.push(wb);
        this.held = all;
      }
      // The reads come in descending order: what lies after this one is not asked for again.
      this.top = to;
      this.held = this.held.filter((wb) => wb.timestamp < to);
      const at = this.held.findLastIndex((wb) => wb.timestamp <= from);
      for (const wb of this.held.filter((wb, i) => i >= at || reachesBeyond(wb, from))) {
        this.given = true;
        yield wb;
      }
      if (from <= low) await this.end();
      return;
    }
    const first = this.held.findLastIndex((wb) => wb.timestamp <= from);
    if (this.over) {
      // Nothing more is decoded: of what was, this read gets what reaches into it.
      this.held = this.held.filter((wb) => wb.timestamp + wb.duration > from);
    } else if (!this.source || first < 0) {
      await this.end();
      const before = this.given;
      this.source = inSequence(
        sound.buffers(from, high, (trouble) => {
          // This decode is of all that is left to play: once it has lost sound for good, nothing
          // follows. That is the rest of the clip, not all of it, if sound was handed out before.
          if (trouble.lost !== 'stretch') this.over = true;
          this.report?.(before && trouble.lost === 'all' ? { ...trouble, lost: 'rest' } : trouble);
        }),
      );
    } else this.held = this.held.filter((wb, i) => i >= first || reachesBeyond(wb, from));
    for (let i = 0; ; i++) {
      if (i === this.held.length) {
        if (!this.source) break;
        let next: IteratorResult<WrappedAudioBuffer, void>;
        try {
          next = await this.source.next();
        } catch (err) {
          // Nothing more comes from this decoder; a later read starts another.
          this.source = null;
          this.held = [];
          throw err;
        }
        if (next.done) break;
        this.held.push(next.value);
      }
      // A buffer that starts where this read ends stays for the read that follows.
      if (this.held[i].timestamp >= to) {
        if (isFollowed(this.held[i])) continue;
        break;
      }
      this.given = true;
      yield this.held[i];
      // Behind this buffer, only what the read that follows can ask for is of any use.
      while (i > 0 && this.held[1].timestamp <= again && !reachesBeyond(this.held[0], again)) {
        this.held.shift();
        i--;
      }
    }
    if (to >= high) await this.end();
  }

  /** Close the decoder and let go of what it gave. */
  async end(): Promise<void> {
    const source = this.source;
    this.source = null;
    this.held = [];
    this.top = -Infinity;
    await source?.return().catch(() => {});
  }
}

/**
 * What a render made in chunks carries from one chunk to the next: for every clip, the decoder
 * part-way through its sound, or the sound itself when the clip plays backwards. Each clip is
 * then decoded once, from where it starts to where it ends, as it is when the same stretch is
 * rendered in one go.
 *
 * Without it every chunk seeks to its own start, and what a decoder gives after a seek is not
 * always placed where the decode before it placed the same sound: WebM and Matroska round packet
 * times to milliseconds, so two decodes begun at different packets can be a millisecond apart. Where
 * two stretches placed differently meet, there is a click.
 */
export class AudioRuns {
  /**
   * Seconds of timeline that the chunk after the one being rendered renders again before its own
   * start (its pre-roll). Sound decoded for an earlier time than that is not carried over.
   */
  lookBack = 0;
  private readonly runs = new Map<string, Run>();

  /**
   * `endSec` is the timeline time (seconds) at which the last chunk ends, when that is known
   * beforehand. Of a clip that goes on after it, only what the render plays is then decoded. That
   * matters most for a clip that plays backwards, whose sound is decoded all at once.
   */
  constructor(readonly endSec = Infinity) {}

  /**
   * The decode of `clip` that is under way, for the mixer that renders the next chunk. A clip
   * inside a compound clip is played once for every clip that shows its sequence, and each of
   * those is a decode of its own: `voice` is the key of the one that is meant.
   */
  of(clip: Clip, voice: string = clip.id): Run {
    const key = `${voice}|${clip.assetId}`;
    let run = this.runs.get(key);
    if (!run) this.runs.set(key, (run = new Run()));
    return run;
  }

  dispose(): void {
    for (const run of this.runs.values()) void run.end();
    this.runs.clear();
  }
}

/**
 * A run of buffers that follow one another, on its way through rate conversion. `next` is where
 * the buffer after the last one given has to begin to belong to the run: seconds of source from
 * the point of the file at which the clip starts to play.
 */
interface Conversion {
  resampler: Resampler;
  rate: number;
  next: number;
}

/** A gain that follows a line: what `follow` has written of it. */
interface Followed {
  /** The line, or the gain at which it stands still since it stopped following one. */
  of: Line | number;
  ways: Ways;
  /** The second of the timeline up to which it is written. */
  written: number;
  /** While it glides from the line before to this one: between which context times, and from which gain. */
  glide: { from: number; to: number; gain: number } | null;
}

interface TrackNodes {
  input: GainNode;
  low: BiquadFilterNode;
  mid: BiquadFilterNode;
  high: BiquadFilterNode;
  comp: DynamicsCompressorNode;
  makeup: GainNode;
  /** What goes down while somebody speaks. Made for a track that does, and in the path from then on. */
  duck: GainNode | null;
  fader: GainNode;
  pan: StereoPannerNode;
  analyser: AnalyserNode | null;
  wiring: string;
  /** The lines that `duck` and `fader` follow; null for one that stands still. */
  ducking: Followed | null;
  riding: Followed | null;
  /**
   * For a track of a compound clip, the key of the compound clip its sound goes on into, as the
   * plan has it: for a track of a run the first of its pieces, and the sound goes into the gain of
   * each of them that is near (see `patchTrack`). Null for a track of the timeline being played,
   * which goes into the master.
   */
  into: string | null;
  /** For a track of a compound clip: whether its panner is in the path. Null until it is patched. */
  panned: boolean | null;
}

/**
 * A compound clip in the mix: the tracks of its sequence play into `gain`, which is the clip's
 * own volume, fades and keyframes, and from there through its pan into the track it is on.
 */
interface SendNodes {
  /** The compound clip, in frames of the timeline being played. */
  clip: Clip;
  gain: GainNode;
  pan: StereoPannerNode;
  /** The key of the track it plays into. */
  into: string;
  /** Whether the panner is in the path. Null until it is patched. */
  panned: boolean | null;
  /**
   * For a piece of a run: the frame of the timeline at which it begins to be heard, where another
   * piece is heard up to there, and the frame at which it stops being heard, where another is
   * heard from there on. Null at an edge that no other piece meets, where it is not cut off.
   */
  opens: number | null;
  closes: number | null;
}

/**
 * The context times between which a piece of a run is heard, each just before the output sample
 * that is the first to be heard, or the first not to be. Null on a side on which it is not cut off.
 */
interface Heard {
  open: number | null;
  close: number | null;
}

/** One value written to a gain: set at `time`, or reached at `time` in a straight line from the one before. */
interface Step {
  ramp: boolean;
  value: number;
  time: number;
}

/**
 * Where a sound comes up from nothing and where it goes down to it (see `AudioPlan`): the frames of the
 * timeline at which it is silent, null for none, and the seconds it is on its way down.
 */
interface Edges {
  rises: number | null;
  breaks: number | null;
  falls: number;
}

/** What the voice `v` of `plan` does at its two ends. */
function edgesOf(plan: AudioPlan, v: AudioVoice): Edges {
  const stops = plan.stops.has(v.key);
  return {
    rises: plan.softIn.has(v.key) ? v.from : null,
    breaks: stops || plan.softOut.has(v.key) ? v.to : null,
    falls: stops ? SOFT_END : SOFT_CUT,
  };
}

/** What `automate` writes the envelope of: a voice, or a compound clip. */
interface Enveloped {
  clip: Clip;
  /** A compound clip has none: they are its voices'. */
  edges?: Edges;
  gain: GainNode;
  pan: StereoPannerNode;
}

export interface Session {
  /** Timeline time (seconds) that plays at context time `t0`. */
  startSec: number;
  t0: number;
  rate: number;
  /** Do not schedule audio past this timeline time (seconds). */
  endSec: number;
}

interface Voice {
  /** Which voice of the plan this is. */
  key: string;
  /** The clip of the timeline its troubles are reported under: itself, or the compound clip it is inside. */
  top: string;
  /**
   * The clip as it lies on the timeline being played. Inside a compound clip that is the clip of
   * the sequence, whole, moved to where the compound clip shows it.
   */
  clip: Clip;
  edges: Edges;
  /** The key of the track it plays into. */
  bus: string;
  /** The frames of the timeline in which it may sound, as the plan has them. */
  from: number;
  to: number;
  /**
   * The same in seconds, where a compound clip cuts the clip short: nothing of it is scheduled
   * before `winFrom` or from `winTo` on. A side that is not cut is without bound, and every clip
   * of the timeline itself is cut on neither: its own start and end are its bounds, as ever.
   */
  winFrom: number;
  winTo: number;
  /**
   * For a retimed voice, what its buffers are scheduled by in place of `clip`: a clip at normal
   * speed over the stream, the file's sound on the clock of `clip` (see `Retimed`). A clip on a
   * speed ramp is retimed, and so is one that keeps its pitch at another speed. Null for every
   * other voice, and until the voice's file is open.
   */
  as: Clip | null;
  /** It has Clear voice and plays as it is, because the noise of its file is not known yet. */
  noisy: boolean;
  /** What its buffers play into. In a preview a gain that is open but for its edges (see `enter` and `leave`). */
  door: GainNode;
  /** The context time at which the door begins to open; null for one that has been open from the start. */
  opens: number | null;
  /** The context time at which it begins to close, for a sound that goes on where the preview ends. */
  closes: number;
  /** Whether the first of its buffers is scheduled. */
  entered: boolean;
  gain: GainNode;
  pan: StereoPannerNode;
  sources: Set<AudioBufferSourceNode>;
  cancelled: boolean;
  /** Context time up to which buffers are scheduled. */
  scheduledUntil: number;
  feeding: boolean;
  done: boolean;
  /** Do not try to open the voice's media again before this time (`performance.now()`). */
  retryAt: number;
  /** Fraction of an output sample the voice is moved by to sit on the sample grid; null until known. */
  nudge: number | null;
  /** Set while the voice's sound is being converted to the context's rate (see `convert`). */
  conversion: Conversion | null;
  /**
   * For a voice of a preview whose sound the page decodes and a worker could: the context time from
   * which it is to be heard. Null until its sound is asked for, and for every other voice.
   */
  due: number | null;
  /**
   * For such a voice where its decoder has more to give before the first of it is heard than what
   * lies at the playhead: how far it has got (see `AudioGraph.reading`). Null for every other voice.
   */
  read: Read | null;
  /**
   * The context time at which its decoder first gave it something, null before that: until then it
   * may be the file that it waits for.
   */
  begun: number | null;
  /** The second of its file up to which it has been read. */
  readTo: number;
  /** Its file, where that is read from a server: see `AudioGraph.takesOver`. */
  far: OffPage | null;
  /** What the worker reads of that file meanwhile. */
  warming: Warming | null;
  /** Since when it is watched, being behind the playhead; null while it is not. */
  behind: Behind | null;
  /**
   * While its decoder has given nothing: the context time since which every look at the voice has
   * found the page short of turns. Null where the last one did not.
   */
  starved: number | null;
  /** Its decoder has failed, and nothing was decoded since (see `Sound.buffers`). */
  failing: boolean;
}

/**
 * How far the file of a voice has been read that is not heard as it is read. A clip that plays
 * backwards is heard once all of it is read, and one that keeps its pitch once two seconds of it
 * are, at its own speed: until then nothing is scheduled of a voice that is well on its way.
 */
interface Read {
  /** What is read so far, as the time it takes to play: up to which context time, or backwards how many seconds. */
  at: number;
  /** How much is needed: seconds beyond the playhead, or backwards in all. */
  needs: number;
}

/** What there was when a voice was seen to be behind the playhead: see `AudioGraph.leftBehind`. */
interface Behind {
  /** The context time. */
  at: number;
  /** How much sound its decoder had to give to be heard at the playhead (see `AudioGraph.short`). */
  short: number;
  /** `AudioGraph.turns` and `AudioGraph.held`. */
  turns: number;
  held: number;
}

/** Fields whose change requires re-scheduling a clip's buffers. */
const structuralKey = (c: Clip): string =>
  `${c.trackId}|${c.assetId}|${c.start}|${c.duration}|${c.sourceIn}|${c.speed}|${c.reverse}|${c.enabled}|${c.audioMuted}|${c.keepPitch === true}|${c.seqId ? 0 : c.clearVoice}|${rampKey(c.ramp)}`;

/** The buses, the sends and the voices of a plan by their keys, each made when first asked for. */
const busesOf = memoByRef(
  (plan: AudioPlan) => new Map(plan.buses.map((b): [string, AudioBus] => [b.key, b])),
);
const sendsOf = memoByRef(
  (plan: AudioPlan) => new Map(plan.sends.map((s): [string, AudioSend] => [s.key, s])),
);
const voicesOf = memoByRef(
  (plan: AudioPlan) => new Map(plan.voices.map((v): [string, AudioVoice] => [v.key, v])),
);

export class AudioGraph {
  /** What every track plays into: in a preview the project's fader, offline the end of the mix. */
  readonly master: GainNode;
  /** What a preview has behind that: the limiter, the meters and the volume at which somebody listens. */
  private readonly end: Master | null;
  /**
   * A source of silence that a preview has under every track and every voice, null offline. A
   * browser does no work for a node while nothing plays into it, the levels written to it for that
   * time included. What was the last of them does not take hold afterwards either: the node stays,
   * for good, at the level it had when the sound before it ended. So music whose line went down
   * between two clips came back as loud as before, and a voice whose first samples were few stayed
   * at the half of its opening. An export has all it plays connected before it begins.
   */
  private readonly silence: ConstantSourceNode | null;
  /** What the silence plays into. */
  private readonly awake = new Set<AudioNode>();
  /**
   * What is known of where somebody speaks and of the noise. Without it no track goes down, and no
   * clip has Clear voice. Set it before the mix is started; when it has found out more, `listened` has
   * the mix follow.
   */
  hearing: Listener | null = null;
  /** By the keys of the plan's buses: the tracks of the timeline, and those of compound clips that sound. */
  private readonly tracks = new Map<string, TrackNodes>();
  /**
   * By the keys of the plan's sends: the compound clips that sound. Of a run, and in a preview,
   * those that are `near`.
   */
  private readonly sends = new Map<string, SendNodes>();
  /**
   * The stretch of the timeline (seconds) in which the pieces of runs have their gains, and in a
   * preview every compound clip its gain and its tracks (see `PIECES_WITHIN`).
   */
  private near = { from: -Infinity, to: Infinity };
  /**
   * By the keys of the plan's buses that are tracks of compound clips: the gains each of them
   * plays into now, one for every piece of its run that is near.
   */
  private readonly fed = new Map<string, Set<AudioNode>>();
  /** By the keys of the plan's voices. */
  private readonly voices = new Map<string, Voice>();
  private readonly sinks = new Map<string, Promise<OpenAudio | AudioProblem['reason'] | null>>();
  /**
   * Told about each clip that stays silent, or falls silent, because of its media. `until` is the
   * timeline time (seconds) at which that clip's sound ends.
   */
  onProblem: ((problem: AudioProblem, until: number) => void) | null = null;
  private project: Project | null = null;
  private session: Session | null = null;
  /** Whether the session took the place of one that was playing. */
  private jumped = false;
  /** What played before and has been taken down (see `leave`), with the context time at which it is over. */
  private leaving: { gone: number; voices: Voice[]; inner: AudioNode[] }[] = [];
  private fps = 30;
  /** When the voices of a preview last gave way to the rest of the page (`performance.now()`). */
  private yieldedAt = 0;
  /**
   * The page has been found too busy to decode as fast as it plays (see `leftBehind`): from then on
   * a worker decodes for this preview.
   */
  private crowded = false;
  /** Turns of the page counted so far, and how many are to be: see `countTurns`. */
  private turns = 0;
  private turnsWanted = 0;
  private counting = false;
  /** When the page last had a turn for the mixer, and for how long something else held it before (ms). */
  private turnedAt = 0;
  private held = 0;
  private readonly meterBuf = new Float32Array(1024);

  constructor(
    readonly ctx: BaseAudioContext,
    private readonly library: MediaLibrary,
    private readonly realtime: boolean,
    /** Decoders carried over from the chunk rendered before this one, and on to the next. */
    private readonly runs: AudioRuns | null = null,
  ) {
    this.end = realtime ? new Master(ctx) : null;
    this.master = this.end?.input ?? ctx.createGain();
    if (!this.end) this.master.connect(ctx.destination);
    this.silence = realtime ? ctx.createConstantSource() : null;
    if (this.silence) {
      this.silence.offset.value = 0;
      this.silence.start();
    }
  }

  /** Have the levels written to `node`, and to what it plays into, take hold with or without a sound. */
  private keepAwake(node: AudioNode): void {
    if (!this.silence || this.awake.has(node)) return;
    this.awake.add(node);
    this.silence.connect(node);
  }

  private letSleep(node: AudioNode): void {
    if (this.awake.delete(node)) this.silence?.disconnect(node);
  }

  /** The volume at which somebody listens to a preview: the last gain before the speakers. */
  get monitor(): GainNode | null {
    return this.end?.monitor ?? null;
  }

  /** Settled when a preview can begin to play (see `Master.ready`): never later than after a moment. */
  get ready(): Promise<void> {
    return this.end?.ready ?? Promise.resolve();
  }

  get isReady(): boolean {
    return this.end?.settled ?? true;
  }

  /** Whether what is heard of a preview goes through the limiter. */
  get limits(): boolean {
    return this.end?.limits ?? false;
  }

  /** Seconds between the mix and what leaves the master: what the limiter holds back. */
  get latency(): number {
    return this.end?.latency ?? 0;
  }

  /** Told ten times a second what has gone through the master, while `count` is on. */
  set onReading(fn: ((reading: MasterReading) => void) | null) {
    if (this.end) this.end.onReading = fn;
  }

  /** Whether what plays from now on is part of what is measured. */
  count(on: boolean): void {
    this.end?.count(on);
  }

  // ─────────────────────────────────────────────────────────────── tracks ──

  /**
   * The nodes of a track, made when first asked for. A track of the timeline being played is kept
   * by its id, plays into the master and has a meter. A track of a compound clip is kept by `key`,
   * its key in the plan, plays into the compound clip `into` (see `syncNodes` and `patchTrack`) and has
   * no meter: such a clip is heard, and metered, on the track it is on.
   */
  private trackNodes(track: Track, key: string = track.id, into: string | null = null): TrackNodes {
    let n = this.tracks.get(key);
    if (!n) {
      const ctx = this.ctx;
      n = {
        input: ctx.createGain(),
        low: ctx.createBiquadFilter(),
        mid: ctx.createBiquadFilter(),
        high: ctx.createBiquadFilter(),
        comp: ctx.createDynamicsCompressor(),
        makeup: ctx.createGain(),
        duck: null,
        fader: ctx.createGain(),
        pan: ctx.createStereoPanner(),
        analyser: this.realtime && into === null ? ctx.createAnalyser() : null,
        wiring: '',
        ducking: null,
        riding: null,
        into,
        panned: null,
      };
      n.low.type = 'lowshelf';
      n.mid.type = 'peaking';
      n.high.type = 'highshelf';
      n.mid.Q.value = 0.9;
      // Everything arrives here in stereo, from a panner. Left to themselves these nodes would go
      // over to one channel when the last sound on the track has ended, and a filter that changes
      // the number of its channels begins anew: what the EQ still had to give was cut off, a step
      // from 0.04 to nothing in noise at full level, or a little later, as the browser found time.
      for (const node of [n.input, n.low, n.mid, n.high, n.comp]) {
        node.channelCount = 2;
        node.channelCountMode = 'explicit';
      }
      if (into === null) {
        n.fader.connect(n.pan);
        n.pan.connect(this.master);
        if (n.analyser) {
          n.analyser.fftSize = 1024;
          n.pan.connect(n.analyser);
        }
      }
      this.keepAwake(n.input);
      this.tracks.set(key, n);
    }
    return n;
  }

  /**
   * Bring the nodes `n` of a track, kept by `key`, in line with the track as it is now. `bus` is the
   * track's place in the plan, which it has while it is audible.
   */
  private syncNodes(
    key: string,
    n: TrackNodes,
    track: Track,
    bus: AudioBus | null,
    immediate: boolean,
  ): void {
    const ctx = this.ctx;
    const eqOn = !!track.eq?.enabled;
    const compOn = !!track.compressor?.enabled;
    // One that stops going down while it plays glides back to its level first, and is taken out of
    // the path when the mix is begun anew.
    const ducks = !!bus && !!track.duck?.enabled;
    if (ducks) n.duck ??= ctx.createGain();
    else if (n.duck && immediate) {
      n.duck.disconnect();
      n.duck = null;
      n.ducking = null;
    }
    const wiring = `${eqOn}|${compOn}|${n.duck !== null}`;
    if (wiring !== n.wiring) {
      // Re-patch the insert chain so disabled processors are truly out of the signal path.
      for (const node of [n.input, n.low, n.mid, n.high, n.comp, n.makeup, n.duck]) node?.disconnect();
      let tail: AudioNode = n.input;
      if (eqOn) {
        tail.connect(n.low);
        n.low.connect(n.mid);
        n.mid.connect(n.high);
        tail = n.high;
      }
      if (compOn) {
        tail.connect(n.comp);
        n.comp.connect(n.makeup);
        tail = n.makeup;
      }
      if (n.duck) {
        tail.connect(n.duck);
        tail = n.duck;
      }
      tail.connect(n.fader);
      n.wiring = wiring;
    }
    if (n.into !== null) {
      // A track of a compound clip is one more track in the way of each of its clips, and a track
      // with nothing set must not change a sample of them: a compound clip made of some clips has
      // to sound as those clips did. A panner in the middle does not quite manage that. It adds to
      // the left channel the right one times the cosine of a quarter turn, which a computer does
      // not take for nothing, and that shows where the left channel is silent. So the panner is
      // in the path only while the pan is set. It is patched in the moment that happens, and taken
      // out again only when the mix is begun anew: out of a mix that is playing, the pan would
      // jump to the middle instead of gliding there.
      const panned = Math.max(-1, Math.min(1, track.pan)) !== 0;
      if (n.panned === null || (panned !== n.panned && (panned || immediate))) {
        n.fader.disconnect();
        n.pan.disconnect();
        if (panned) n.fader.connect(n.pan);
        n.panned = panned;
        // Its sound leaves it elsewhere now, and goes on into what it went into.
        for (const gain of this.fed.get(key) ?? []) (panned ? n.pan : n.fader).connect(gain);
      }
    }
    const now = ctx.currentTime;
    const set = (p: AudioParam, v: number) => {
      if (immediate) p.value = v;
      else p.setTargetAtTime(v, now, 0.015);
    };
    if (track.eq) {
      set(n.low.frequency, track.eq.lowFreq);
      set(n.mid.frequency, track.eq.midFreq);
      set(n.high.frequency, track.eq.highFreq);
      set(n.low.gain, track.eq.low);
      set(n.mid.gain, track.eq.mid);
      set(n.high.gain, track.eq.high);
    }
    if (track.compressor) {
      const c = track.compressor;
      set(n.comp.threshold, c.threshold);
      set(n.comp.ratio, c.ratio);
      set(n.comp.attack, c.attack);
      set(n.comp.release, c.release);
      set(n.comp.knee, c.knee);
      set(n.makeup.gain, dbToGain(c.makeup));
    }
    const volume = bus ? dbToGain(track.volume) : 0;
    const points = bus && track.volumeKeys?.length ? trackLine(track.volumeKeys, bus.by, this.fps) : null;
    n.riding = this.follow(n.fader.gain, points ?? volume, n.riding, immediate);
    if (!n.riding) set(n.fader.gain, volume);
    if (n.duck) this.duckNodes(n, bus, immediate);
    set(n.pan.pan, Math.max(-1, Math.min(1, track.pan)));
  }

  /** The gain of a track that goes down, in line with what is known of where somebody speaks. */
  private duckNodes(n: TrackNodes, bus: AudioBus | null, immediate: boolean): void {
    const ducking = bus && this.hearing ? duckingOf(this.project!, bus, this.hearing) : null;
    n.ducking = this.follow(n.duck!.gain, ducking?.line ?? 1, n.ducking, immediate);
  }

  /**
   * More has been found out about where somebody speaks: every track that goes down for it follows
   * from here on, gliding there where the mix is playing. True when the noise of a file has become
   * known that plays as it is meanwhile, although it is to have Clear voice: start again for that.
   */
  listened(): boolean {
    if (!this.project || !this.session) return false;
    const buses = busesOf(audioPlan(this.project));
    for (const [key, n] of this.tracks) if (n.duck) this.duckNodes(n, buses.get(key) ?? null, false);
    return Array.from(this.voices.values()).some((v) => v.noisy && this.printOf(v.clip) !== null);
  }

  /**
   * The print of the noise in a clip's file, if the clip has Clear voice and it is known. That is not so
   * of a file that was not there yet when it was to be listened to: asking has it listened to again.
   */
  private printOf({ clearVoice, assetId }: Clip): NoisePrint | null {
    if (!(clearVoice > 0) || !assetId) return null;
    const print = this.hearing?.print?.(assetId) ?? null;
    return this.hearing?.noiseUnheard?.(assetId) ? null : print;
  }

  /**
   * Have a gain follow a line from now on, or stand still at a gain. `was` is what it has followed
   * until now. Returns what it follows from here on: null for one that stands still and has followed
   * nothing since the mix was begun, which is left to whoever sets it.
   *
   * Nothing is written while the line stays the same object, which it does until something moves it
   * (see `duckingOf` and `trackLine`). A preview gets a minute of it, and more as it plays on.
   */
  private follow(
    param: AudioParam,
    of: Line | number,
    was: Followed | null,
    immediate: boolean,
  ): Followed | null {
    if (!immediate && was && was.of === of) return was;
    const still = typeof of === 'number';
    if (still && !was) return null;
    // After a jump the gain is still at the old place, and so is the last of the sound.
    const at = immediate && !(this.jumped && was);
    const from = this.realtime ? this.ctx.currentTime : 0;
    // What was written for the time to come is void.
    param.cancelScheduledValues(from);
    if (still && at) {
      param.setValueAtTime(of, from);
      return null;
    }
    const f: Followed = {
      of,
      ways: still
        ? new Ways(
            [],
            () => of,
            () => 1,
          )
        : gainOf(of),
      written: this.timelineSec(from),
      glide: null,
    };
    if (at) param.setValueAtTime(f.ways.at(f.written), from);
    else {
      // From where it is now, which is on the line it followed, or on the way to that.
      const to = from + (immediate ? SOFT : LINE_GLIDE);
      f.glide = { from, to, gain: was ? this.gainAt(was, from) : param.value };
      f.written = this.timelineSec(f.glide.to);
      param.setValueAtTime(f.glide.gain, from);
      param.linearRampToValueAtTime(f.ways.at(f.written), f.glide.to);
    }
    this.write(param, f);
    return f;
  }

  /** The gain that is written of a line at a context time. */
  private gainAt({ ways, glide }: Followed, time: number): number {
    if (!glide || time >= glide.to) return ways.at(this.timelineSec(time));
    const there = ways.at(this.timelineSec(glide.to));
    return glide.gain + ((there - glide.gain) * (time - glide.from)) / (glide.to - glide.from);
  }

  /** Write on what a gain follows: offline to the end of what is rendered, in a preview as far as need be. */
  private write(param: AudioParam, f: Followed): void {
    const { endSec } = this.session!;
    const until = this.realtime
      ? Math.min(endSec, this.timelineSec(this.ctx.currentTime) + LINES_AHEAD)
      : endSec;
    while (f.written < until) {
      const next = f.ways.after(f.written);
      if (next === null) {
        // It is level from here on, for good.
        f.written = Infinity;
        return;
      }
      param.linearRampToValueAtTime(f.ways.at(next), this.ctxTime(next));
      f.written = next;
    }
  }

  /** A preview has played on: write on the lines that are coming to an end. */
  private writeOn(nowTl: number): void {
    for (const n of this.tracks.values()) {
      if (n.duck && n.ducking && n.ducking.written < nowTl + LINES_LEFT) this.write(n.duck.gain, n.ducking);
      if (n.riding && n.riding.written < nowTl + LINES_LEFT) this.write(n.fader.gain, n.riding);
    }
  }

  private syncTracks(project: Project, immediate: boolean): void {
    this.end?.sync(project, immediate);
    const { audio } = tracksOf(project);
    const buses = busesOf(audioPlan(project));
    const seen = new Set<string>();
    for (const t of audio) {
      seen.add(t.id);
      this.syncNodes(t.id, this.trackNodes(t), t, buses.get(t.id) ?? null, immediate);
    }
    for (const [id, n] of this.tracks) {
      if (seen.has(id)) continue;
      // The tracks of a compound clip are not among the project's own. They stay, and follow
      // their tracks' settings, for as long as the plan has them (and see `letGo`).
      const bus = n.into !== null ? buses.get(id) : undefined;
      if (bus && bus.into !== null) {
        this.syncNodes(id, n, bus.track, bus, immediate);
        continue;
      }
      this.dropTrack(id, n);
    }
  }

  private dropTrack(key: string, n: TrackNodes): void {
    this.letSleep(n.input);
    for (const node of nodesOf(n)) node.disconnect();
    this.tracks.delete(key);
    this.fed.delete(key);
  }

  /**
   * Let go of the tracks of compound clips that are not near what a preview plays, once the compound
   * clips themselves are gone (`syncSends`). A track stays for a clip that is to play into it, be it
   * a clip or a compound clip: one that has a voice before it is near, while shuttling. The voices
   * of what is over by that long are kept until the play ends, and nothing more comes from them.
   */
  private letGo(): void {
    if (!this.realtime) return;
    const used = new Set<string>();
    for (const v of this.voices.values()) if (v.to > this.near.from * this.fps) used.add(v.bus);
    for (const n of this.sends.values()) used.add(n.into);
    const plan = audioPlan(this.project!);
    for (const [key, n] of this.tracks)
      if (n.into !== null && !used.has(key) && !this.nearby(piecesOf(plan, n.into)).length)
        this.dropTrack(key, n);
  }

  /**
   * The nodes of the plan's bus `key`. Those of a compound clip's track are made here, when the
   * first voice that plays into it is, together with the compound clip they play into. Null when
   * the plan has no such bus.
   */
  private busNodes(key: string): TrackNodes | null {
    const have = this.tracks.get(key);
    if (have) return have;
    const bus = busesOf(audioPlan(this.project!)).get(key);
    if (!bus) return null;
    if (bus.into === null) return this.trackNodes(bus.track);
    const into = sendsOf(audioPlan(this.project!)).get(bus.into);
    if (!into || (this.wanted(into) && !this.sendNodes(into.key))) return null;
    const n = this.trackNodes(bus.track, key, bus.into);
    this.syncNodes(key, n, bus.track, bus, true);
    this.patchTrack(key, n);
    return n;
  }

  /**
   * Connect the track `n` of a compound clip, kept by `key`, to what takes its sound in the plan
   * as it is now: the gain of the compound clip, or of every piece near by of the run it is a
   * track of. A piece that has no nodes yet gets them here, and what is no longer among the pieces
   * is let go of. Only what changes is touched: a piece that is added to a run that plays is one
   * more thing its tracks play into, and nothing in the way of the sound is taken out or put in
   * for it.
   */
  private patchTrack(key: string, n: TrackNodes): void {
    let fed = this.fed.get(key);
    if (!fed) this.fed.set(key, (fed = new Set()));
    const want: AudioNode[] = [];
    let same = true;
    for (const piece of this.nearby(piecesOf(audioPlan(this.project!), n.into!))) {
      const send = this.sendNodes(piece.key);
      if (!send) continue;
      want.push(send.gain);
      if (!fed.has(send.gain)) same = false;
    }
    if (same && want.length === fed.size) return;
    const tail = n.panned ? n.pan : n.fader;
    const wanted = new Set(want);
    for (const gain of fed) {
      if (wanted.has(gain)) continue;
      tail.disconnect(gain);
      fed.delete(gain);
    }
    for (const gain of want) {
      if (fed.has(gain)) continue;
      tail.connect(gain);
      fed.add(gain);
    }
  }

  /** Every track of a compound clip that has nodes, connected to what takes its sound now. */
  private patchTracks(): void {
    for (const [key, n] of this.tracks) if (n.into !== null) this.patchTrack(key, n);
  }

  // ─────────────────────────────────────────────────────── compound clips ──

  /**
   * The pieces of runs that have gains from now on, and the compound clips that a preview has at
   * all, are those around timeline time `at` (seconds), where a preview plays, or around all that an
   * offline mix plays.
   */
  private lookAround(at: number): void {
    const end = this.realtime ? at : this.session!.endSec;
    this.near = { from: at - PIECES_WITHIN, to: end + PIECES_WITHIN };
  }

  /**
   * Whether a compound clip is to have nodes when its tracks have: when it is near. An offline mix
   * makes the tracks of those that it plays and of no others, so there it is always, but for a
   * piece of a run.
   */
  private wanted(send: AudioSend): boolean {
    if (send.mix === undefined && !this.realtime) return true;
    return send.to > this.near.from * this.fps && send.from < this.near.to * this.fps;
  }

  /**
   * Those of a run's pieces that are to have nodes, or of the one compound clip that is no run. They
   * follow one another, so no other piece is looked at.
   */
  private nearby(pieces: readonly AudioSend[]): readonly AudioSend[] {
    if (pieces.length < 2) return pieces.filter((piece) => this.wanted(piece));
    let first = 0;
    for (let hi = pieces.length; first < hi;) {
      const mid = (first + hi) >> 1;
      if (pieces[mid].to <= this.near.from * this.fps) first = mid + 1;
      else hi = mid;
    }
    let end = first;
    while (end < pieces.length && this.wanted(pieces[end])) end++;
    return pieces.slice(first, end);
  }

  /** The nodes of the plan's send `key`, made when first asked for. Null when the plan has no such send. */
  private sendNodes(key: string): SendNodes | null {
    const have = this.sends.get(key);
    if (have) return have;
    const send = sendsOf(audioPlan(this.project!)).get(key);
    const into = send ? this.busNodes(send.into) : null;
    if (!send || !into) return null;
    const n: SendNodes = {
      clip: send.clip,
      gain: this.ctx.createGain(),
      pan: this.ctx.createStereoPanner(),
      into: send.into,
      panned: null,
      opens: send.prev === undefined ? null : send.from,
      closes: send.next === undefined ? null : send.to,
    };
    this.patchSend(n, into, true);
    this.sends.set(key, n);
    this.automateSend(n, this.realtime ? this.ctx.currentTime : 0);
    return n;
  }

  /**
   * Connect a compound clip to the track it plays into: through its panner while it has a pan or
   * pan keyframes, and past it while it has none (see `syncNodes` for why). `anew` when the track
   * is another than before.
   */
  private patchSend(n: SendNodes, into: TrackNodes, anew: boolean): void {
    const panned = n.clip.pan !== 0 || (n.clip.keyframes.pan?.length ?? 0) > 0;
    if (!anew && panned === n.panned) return;
    n.gain.disconnect();
    n.pan.disconnect();
    if (panned) {
      n.gain.connect(n.pan);
      n.pan.connect(into.input);
    } else n.gain.connect(into.input);
    n.panned = panned;
  }

  /** Program a compound clip's own envelope and pan from context time `from` onward. */
  private automateSend(n: SendNodes, from: number): void {
    // Its nodes outlive the mix they were made for, and what was written for another is void.
    n.pan.pan.cancelScheduledValues(Math.max(0, from));
    const cut = n.opens !== null || n.closes !== null;
    this.automate(
      n,
      from,
      cut
        ? {
            open: n.opens === null ? null : this.edge(n.opens),
            close: n.closes === null ? null : this.edge(n.closes),
          }
        : null,
    );
  }

  /**
   * The context time at which a piece of a run that begins on `frame` begins to be heard, and one
   * that ends there stops: half a sample before the first output sample at or after the frame's
   * own time. Both are worked out from the frame and from nothing else of either piece, so they
   * are the same number, and a time between two samples leaves no doubt about which sample is the
   * first to follow it: the one piece is heard up to the sample before, the other from that
   * sample on, wherever between two samples the frame begins (at 29.97 frames a second it mostly
   * does). A sample that rounding noise puts a hair before the frame is on it, as for the samples
   * of a clip that is converted.
   */
  private edge(frame: number): number {
    const rate = this.ctx.sampleRate;
    const time = this.ctxTime(framesToSeconds(frame, this.project!.settings));
    return (Math.ceil(time * rate - HALF_SAMPLE_BIAS) - 0.5) / rate;
  }

  /**
   * Write the envelope `steps` of a piece of a run to its gain from context time `from` on, at
   * nothing before `heard.open` and from `heard.close` on. That is what makes a piece heard over
   * its own frames only: every piece of the run is given the same sound all the time.
   *
   * Where the piece is heard the envelope is the one it has. It begins at `open` with the value
   * it has there, and a ramp that is under way at `close` is ended there, at the value it has
   * reached: left to end after the gain is set to nothing, it would bring the gain up again.
   */
  private cutTo(g: AudioParam, steps: Step[], from: number, heard: Heard): void {
    const { open, close } = heard;
    // Already over: nothing more of it is heard.
    if (close !== null && from >= close) {
      g.setValueAtTime(0, from);
      return;
    }
    // The envelope at `time`, which lies before step `i` and not before the one ahead of it.
    const at = (i: number, time: number): number => {
      const last = steps[i - 1];
      const next = steps[i];
      if (!last) return next?.value ?? 0;
      if (!next?.ramp || next.time <= last.time) return last.value;
      return last.value + ((next.value - last.value) * (time - last.time)) / (next.time - last.time);
    };
    let i = 0;
    if (open !== null && from < open) {
      g.setValueAtTime(0, from);
      while (i < steps.length && steps[i].time <= open) i++;
      g.setValueAtTime(at(i, open), open);
    }
    for (; i < steps.length; i++) {
      const { ramp, value, time } = steps[i];
      if (close !== null && time >= close) {
        if (ramp) g.linearRampToValueAtTime(at(i, close), close);
        break;
      }
      if (ramp) g.linearRampToValueAtTime(value, time);
      else g.setValueAtTime(value, time);
    }
    if (close !== null) g.setValueAtTime(0, close);
  }

  /**
   * Bring the compound clips that have nodes in line with the plan: one that is no longer in it
   * goes, and so does one that is not near any more (see `wanted`); one that is on another track is
   * connected to that; and one that has changed, or all of them when the mix begins anew
   * (`immediate`), gets its envelope written again. A piece of a run has changed as well when the
   * frames over which it is heard have: a neighbour came or went.
   */
  private syncSends(project: Project, immediate: boolean): void {
    if (!this.sends.size) return;
    const sends = sendsOf(audioPlan(project));
    const now = this.realtime ? this.ctx.currentTime : 0;
    for (const [key, n] of this.sends) {
      const send = sends.get(key);
      const into = send && this.wanted(send) ? this.busNodes(send.into) : null;
      if (!send || !into) {
        n.gain.disconnect();
        n.pan.disconnect();
        this.sends.delete(key);
        continue;
      }
      const moved = send.into !== n.into;
      const opens = send.prev === undefined ? null : send.from;
      const closes = send.next === undefined ? null : send.to;
      const changed = send.clip !== n.clip || opens !== n.opens || closes !== n.closes;
      n.clip = send.clip;
      n.into = send.into;
      n.opens = opens;
      n.closes = closes;
      this.patchSend(n, into, moved);
      if (immediate || changed) this.automateSend(n, now);
    }
  }

  // ─────────────────────────────────────────────────────────────── timing ──

  private ctxTime(timelineSec: number): number {
    const s = this.session!;
    return s.t0 + (timelineSec - s.startSec) / s.rate;
  }

  private timelineSec(ctxTime: number): number {
    const s = this.session!;
    return s.startSec + (ctxTime - s.t0) * s.rate;
  }

  // ─────────────────────────────────────────────────────────────── voices ──

  /** The decoder for an asset's sound; null when it has none, or the reason it cannot be had. */
  private sinkFor(assetId: string): Promise<OpenAudio | AudioProblem['reason'] | null> {
    let p = this.sinks.get(assetId);
    if (!p) {
      const { patience } = this.library;
      const opening = this.library.open(assetId, true).then(async (m) => {
        if (typeof m === 'string') {
          // Nothing that lasts: a missing file may have arrived by the time the next voice asks,
          // and one that did not open is tried again when playback next starts.
          if (this.sinks.get(assetId) === opening) this.sinks.delete(assetId);
          return m;
        }
        if (!m.audio) return null;
        if (!m.audioDecodable) return 'undecodable';
        const { offPage } = m;
        const aside = () => (this.crowded ? offPage : null);
        const sound = new Sound(assetId, m.audio, aside, soundEnd(m));
        return {
          sound: patience && !m.local ? new Patiently(sound, patience) : sound,
          start: m.audioStart,
          rate: await m.audio.getSampleRate(),
          offPage,
        };
      });
      this.sinks.set(assetId, (p = opening));
    }
    return p;
  }

  /**
   * Program a voice's gain envelope from context time `from` onward, or a compound clip's. For a
   * piece of a run, `heard` says between which times it is heard at all (see `cutTo`).
   */
  private automate(v: Enveloped, from: number, heard: Heard | null = null): void {
    const project = this.project!;
    const clip = v.clip;
    const param = v.gain.gain;
    // The envelope of a piece of a run is noted down first, and written cut to where it is heard.
    const noted: Step[] = [];
    const g: Pick<AudioParam, 'setValueAtTime' | 'linearRampToValueAtTime'> = heard
      ? {
          setValueAtTime: (value, time) => (noted.push({ ramp: false, value, time }), param),
          linearRampToValueAtTime: (value, time) => (noted.push({ ramp: true, value, time }), param),
        }
      : param;
    const startSec = framesToSeconds(clip.start, project.settings);
    const frameAt = (ctxT: number) => (this.timelineSec(ctxT) - startSec) * this.fps;
    const { rises = null, breaks = null, falls = SOFT_END } = v.edges ?? {};
    // One that breaks off goes straight down to nothing from the frame `turn` of the clip to `end`.
    const end = breaks === null ? Infinity : breaks - clip.start;
    const soft = falls * this.fps;
    const turn = Math.max(0, end - soft);
    // One that comes up out of a cut does so from the frame `begin` to `up`.
    const begin = rises === null ? -Infinity : rises - clip.start;
    const up = begin + SOFT_CUT * this.fps;
    // Sampled just inside the clip, so that its last point does not read the silence after it.
    const inside = clip.duration - 1e-3;
    const level = (f: number): number => clipGainAt(clip, Math.min(f, inside));
    const eased = (f: number): number =>
      (f > turn ? Math.max(0, (end - f) / soft) : 1) * (f < up ? Math.max(0, (f - begin) / (up - begin)) : 1);
    param.cancelScheduledValues(Math.max(0, from));
    const f0 = Math.max(0, Math.min(clip.duration, frameAt(from)));
    g.setValueAtTime(f0 < clip.duration ? level(f0) * eased(f0) : clipGainAt(clip, f0), Math.max(0, from));
    if (f0 <= 0) {
      // The clip has not started yet: pin the envelope's first value to the clip start so ramps
      // begin there rather than at the moment we happened to schedule.
      const tStart = this.ctxTime(startSec);
      if (tStart > from) g.setValueAtTime(level(0) * eased(0), tStart);
    }
    // Breakpoints, with fades subdivided so the equal-power curve is followed closely.
    const pts: number[] = [];
    const bps = gainBreakpoints(clip);
    for (let i = 0; i < bps.length - 1; i++) {
      const a = bps[i];
      const b = bps[i + 1];
      const steps = b - a > 1 ? Math.min(12, Math.ceil(b - a)) : 1;
      for (let k = 1; k <= steps; k++) pts.push(a + ((b - a) * k) / steps);
    }
    // The envelope is a straight line from each point to the next. What happens at the ends of the clip
    // bends it there and leaves it as it is in between: no point goes, and at a bend the line is read off.
    const line = pts.map((f): [number, number] => [f, level(f)]);
    for (const f of [begin, up, turn, end]) {
      if (f <= 0 || f >= clip.duration) continue;
      const i = line.findIndex(([at]) => at >= f);
      const [b, to] = line[i];
      const [a, was] = line[i - 1] ?? [0, level(0)];
      if (b > f) line.splice(i, 0, [f, was + ((to - was) * (f - a)) / (b - a)]);
    }
    for (const [f, gain] of line) {
      if (f <= f0) continue;
      const t = this.ctxTime(startSec + f / this.fps);
      if (t <= from) continue;
      g.linearRampToValueAtTime(gain * eased(f), t);
    }
    if (heard) this.cutTo(param, noted, Math.max(0, from), heard);
    const pan = v.pan.pan;
    const side = (f: number): number => Math.max(-1, Math.min(1, animated(clip, 'pan', f, clip.pan)));
    const keys = clip.keyframes.pan;
    if (!keys?.length) {
      pan.setValueAtTime(side(f0), Math.max(0, from));
      return;
    }
    // The same for the pan: it begins where the clip does, and goes the way its keyframes say.
    const ways = keysOf(keys, this.fps, side);
    const timeOf = (f: number): number => this.ctxTime(startSec + f / this.fps);
    pan.setValueAtTime(ways.at(f0), Math.max(0, from));
    if (f0 <= 0 && timeOf(0) > from) pan.setValueAtTime(ways.at(0), timeOf(0));
    for (let f = ways.after(f0); f !== null; f = f < clip.duration ? ways.after(f) : null)
      pan.linearRampToValueAtTime(ways.at(f), timeOf(f));
  }

  /**
   * The clip of the timeline that the plan's voice `entry` is heard on: itself, or the outermost
   * of the compound clips it is inside. Its sound goes from bus to send to bus, and the last send
   * on the way to the master is that compound clip.
   */
  private topOf(entry: AudioVoice): string {
    const plan = audioPlan(this.project!);
    let top = entry.clip.id;
    for (let bus = busesOf(plan).get(entry.bus); bus && bus.into !== null;) {
      const send = sendsOf(plan).get(bus.into);
      if (!send) break;
      top = send.clip.id;
      bus = busesOf(plan).get(send.into);
    }
    return top;
  }

  private makeVoice(entry: AudioVoice): Voice | null {
    const track = this.busNodes(entry.bus);
    if (!track) return null;
    const { clip, from, to } = entry;
    const settings = this.project!.settings;
    const ctx = this.ctx;
    const gain = ctx.createGain();
    // Up-mix mono sources to dual-mono before panning. Otherwise the panner's equal-power law
    // would play every mono clip 3 dB quieter than its meter reads.
    gain.channelCount = 2;
    gain.channelCountMode = 'explicit';
    gain.channelInterpretation = 'speakers';
    const pan = ctx.createStereoPanner();
    const door = this.realtime ? ctx.createGain() : gain;
    let closes = Infinity;
    if (door !== gain) {
      door.connect(gain);
      const { endSec } = this.session!;
      if (framesToSeconds(to, settings) > endSec) {
        closes = this.ctxTime(endSec);
        door.gain.setValueAtTime(1, closes);
        door.gain.linearRampToValueAtTime(0, closes + SOFT);
      }
    }
    gain.connect(pan);
    pan.connect(track.input);
    this.keepAwake(door);
    return {
      key: entry.key,
      top: this.topOf(entry),
      clip,
      edges: edgesOf(audioPlan(this.project!), entry),
      bus: entry.bus,
      from,
      to,
      winFrom: from > clip.start ? framesToSeconds(from, settings) : -Infinity,
      winTo: to < clipEnd(clip) ? framesToSeconds(to, settings) : Infinity,
      as: null,
      noisy: false,
      door,
      opens: null,
      closes,
      entered: false,
      gain,
      pan,
      sources: new Set(),
      cancelled: false,
      scheduledUntil: 0,
      feeding: false,
      done: false,
      retryAt: 0,
      nudge: null,
      conversion: null,
      due: null,
      read: null,
      begun: null,
      readTo: 0,
      far: null,
      warming: null,
      behind: null,
      starved: null,
      failing: false,
    };
  }

  /**
   * The second of the timeline up to which a preview or a render has sound. A preview has a moment
   * more than it plays, in which what goes on there is taken down.
   */
  private get soundsTo(): number {
    const { endSec, rate } = this.session!;
    return this.realtime ? endSec + SOFT * rate : endSec;
  }

  private killVoice(v: Voice): void {
    v.cancelled = true;
    v.warming?.stop();
    for (const s of v.sources) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
      s.disconnect();
    }
    v.sources.clear();
    v.conversion = null;
    this.letSleep(v.door);
    v.door.disconnect();
    v.gain.disconnect();
    v.pan.disconnect();
  }

  /**
   * The first buffer of a voice begins at context time `at`. A preview that comes into it in the
   * middle of its sound, because it has jumped there or the voice was `late`, opens the door from
   * there on. One that begins to play from rest does not: it has every sample an export has.
   */
  private enter(v: Voice, at: number, late: boolean): void {
    if (v.entered) return;
    v.entered = true;
    if (!this.realtime) return;
    const begins = Math.max(framesToSeconds(v.clip.start, this.project!.settings), v.winFrom);
    if (!late && !(this.jumped && this.session!.startSec > begins)) return;
    v.opens = at;
    v.door.gain.setValueAtTime(0, at);
    v.door.gain.linearRampToValueAtTime(1, at + SOFT);
  }

  /**
   * Take down what a preview plays, within `SOFT` seconds, and let go of it after that. The tracks
   * of the timeline stay, for what comes next plays through them, and their gains are held where
   * they are. A compound clip has other levels at the next place, so its nodes go with what they
   * play and are made anew when they are asked for.
   */
  private leave(): void {
    const { ctx } = this;
    const now = ctx.currentTime;
    const gone = now + SOFT;
    const voices = [...this.voices.values()];
    for (const v of voices) {
      v.cancelled = true;
      v.warming?.stop();
      v.conversion = null;
      const opened = v.opens === null ? 1 : (now - v.opens) / SOFT;
      const open = Math.max(0, Math.min(1, opened, 1 - (now - v.closes) / SOFT));
      v.door.gain.cancelScheduledValues(0);
      v.door.gain.setValueAtTime(open, now);
      v.door.gain.linearRampToValueAtTime(0, gone);
      for (const source of v.sources) source.stop(gone);
    }
    const held = (f: Followed | null): Followed | null => {
      if (!f) return null;
      const gain = this.gainAt(f, now);
      const ways = new Ways(
        [],
        () => gain,
        () => 1,
      );
      return { of: gain, ways, written: Infinity, glide: null };
    };
    const inner: AudioNode[] = [...this.sends.values()].flatMap((n) => [n.gain, n.pan]);
    this.sends.clear();
    for (const [key, n] of this.tracks) {
      if (n.into === null) {
        n.riding = held(n.riding);
        n.ducking = held(n.ducking);
        continue;
      }
      inner.push(...nodesOf(n));
      this.tracks.delete(key);
      this.fed.delete(key);
    }
    this.leaving.push({ gone, voices, inner });
    // For a preview that stays where it stopped. One that goes on sees to it as it plays.
    setTimeout(() => this.clearAway(), 100);
  }

  /** Let go of what has been taken down: all of it that is over by now, or everything. */
  private clearAway(everything = false): void {
    const now = this.ctx.currentTime;
    this.leaving = this.leaving.filter(({ gone, voices, inner }) => {
      if (!everything && now <= gone) return true;
      for (const v of voices) this.killVoice(v);
      for (const node of inner) {
        this.letSleep(node);
        node.disconnect();
      }
      return false;
    });
  }

  /** Whether sound at `sampleRate`, read at `speed`, is the context's own samples one for one. */
  private passes(sampleRate: number, speed: number): boolean {
    return sampleRate === this.ctx.sampleRate && Math.abs(speed - 1) < 1e-9;
  }

  /**
   * Whether sound that does not pass as it is, read at `step` of its samples per output sample,
   * gets converted here (see `convert`). In an export it always is. A preview has to stay ahead
   * of the clock on the thread that also draws the picture, and what it does not convert in time
   * is not heard at all. The work grows with the step: a few clips sped up a hundred times take
   * longer to convert than to play. So beyond the step up to which the kernel has all its lobes a
   * preview leaves the sound to the buffer sources, which play at the matching rate themselves,
   * coarsely and for a fraction of the work. It does the same with everything while shuttling,
   * which is for finding one's place.
   */
  private converting(step: number): boolean {
    return this.session!.rate === 1 && (!this.realtime || step < FULL_KERNEL_STEP + 1e-9);
  }

  /** Hand a node to the voice that plays it, to be stopped with the voice and let go when it ends. */
  private adopt(v: Voice, node: AudioBufferSourceNode): void {
    v.sources.add(node);
    node.onended = () => {
      v.sources.delete(node);
      node.disconnect();
      // Nothing more of the voice is heard, so its levels may rest.
      if (v.done && !v.sources.size) this.letSleep(v.door);
    };
  }

  /** Schedule converted samples; the first of them belongs on context sample `out.first`. */
  private play(v: Voice, out: Resampled | null): void {
    if (!out) return;
    const rate = this.ctx.sampleRate;
    // Late (decode lag): skip the part that should already have played.
    const late = Math.max(0, Math.ceil(this.ctx.currentTime * rate) - out.first);
    const length = out.data[0].length - late;
    if (length <= 0) return;
    const buffer = this.ctx.createBuffer(out.data.length, length, rate);
    out.data.forEach((samples, c) => buffer.copyToChannel(samples.subarray(late), c));
    const node = this.ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(v.door);
    this.enter(v, (out.first + late) / rate, late > 0);
    // On a whole sample, at the context's rate and at normal speed: played as computed. The end
    // is given as well, a quarter of a sample short. Left to work it out from the buffer's length
    // in seconds, the browser plays the last sample twice for the lengths that come back from
    // that a hair too long (about one in sixteen), on top of the first sample of what follows.
    node.start((out.first + late) / rate, 0, (length - 0.25) / rate);
    this.adopt(v, node);
  }

  /** The run of buffers being converted has ended: play out what its last samples still reach. */
  private endConversion(v: Voice): void {
    if (!v.conversion) return;
    this.play(v, v.conversion.resampler.finish());
    v.conversion = null;
  }

  /**
   * Schedule one decoded buffer of a voice whose sound is not the context's samples one for one:
   * another sample rate, another speed, or both. A buffer source left to play it at the matching
   * rate would draw a line between neighbouring samples. Instead the output samples are computed
   * here, band-limited, each at its exact place on the context's sample grid, and played as they
   * are. Returns the context time at which the buffer ends.
   */
  private convert(v: Voice, wb: WrappedAudioBuffer, srcOffset: number): number {
    const project = this.project!;
    const s = this.session!;
    const clip = v.as ?? v.clip;
    const buffer = wb.buffer;
    const per = sourcePerFrame(clip, project) * this.fps;
    const clipStartSec = framesToSeconds(clip.start, project.settings);
    const clipEndSec = framesToSeconds(clipEnd(clip), project.settings);
    const bufStart = wb.timestamp - srcOffset;
    const seconds = buffer.length / buffer.sampleRate;
    // Source seconds from where the clip starts to play to the first sample of this buffer that
    // is heard: its first one, or its last when the clip runs backwards, as the reversed buffers
    // of the other path are placed.
    const lead = clip.reverse
      ? clip.sourceIn + (clipEndSec - clipStartSec) * per - (bufStart + seconds)
      : bufStart - clip.sourceIn;
    let run = v.conversion;
    if (
      run &&
      (run.rate !== buffer.sampleRate ||
        run.resampler.channels !== buffer.numberOfChannels ||
        Math.abs(lead - run.next) * buffer.sampleRate > 1e-3)
    ) {
      // Not the continuation of what came before (a gap in the file, a change of format). Each
      // run fades into silence at its ends over the reach of the kernel, and runs add up.
      this.endConversion(v);
      run = null;
    }
    if (!run) {
      const rate = this.ctx.sampleRate;
      // Context sample `i` is heard at timeline time `startSec + (i / rate - t0) * s.rate`, which
      // lies `(that - clipStartSec) * per` source seconds into the clip: `origin + i * step`
      // source samples from the start of this run.
      const step = (per * s.rate * buffer.sampleRate) / rate;
      const origin = ((s.startSec - s.t0 * s.rate - clipStartSec) * per - lead) * buffer.sampleRate;
      // The clip sounds on the samples from its start up to its end, and a sample that rounding
      // noise puts a hair before either edge is on it.
      const sampleAt = (timelineSec: number) =>
        Math.ceil(this.ctxTime(timelineSec) * rate - HALF_SAMPLE_BIAS);
      const first = sampleAt(Math.max(s.startSec, clipStartSec, v.winFrom));
      const last = sampleAt(Math.min(this.soundsTo, clipEndSec, v.winTo));
      run = {
        resampler: new Resampler(buffer.numberOfChannels, origin, step, first, last),
        rate: buffer.sampleRate,
        next: lead,
      };
      v.conversion = run;
    }
    run.next = lead + seconds;
    const channels: Float32Array[] = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const samples = buffer.getChannelData(c);
      channels.push(clip.reverse ? samples.slice().reverse() : samples);
    }
    this.play(v, run.resampler.push(channels));
    return this.ctxTime(clipStartSec + (lead + seconds) / per);
  }

  /** Schedule one decoded buffer of a voice. Returns the context time at which it ends. */
  private scheduleBuffer(v: Voice, wb: WrappedAudioBuffer, srcOffset: number): number {
    const project = this.project!;
    const clip = v.as ?? v.clip;
    const s = this.session!;
    const per = sourcePerFrame(clip, project) * this.fps; // source seconds per timeline second
    const exact = this.passes(wb.buffer.sampleRate, per * s.rate);
    const step = (per * s.rate * wb.buffer.sampleRate) / this.ctx.sampleRate;
    if (!exact && this.converting(step)) return this.convert(v, wb, srcOffset);
    this.endConversion(v);
    const clipStartSec = framesToSeconds(clip.start, project.settings);
    const clipEndSec = framesToSeconds(clipEnd(clip), project.settings);
    const bufStart = wb.timestamp - srcOffset; // source time of the buffer's first sample
    const bufEnd = bufStart + wb.buffer.duration;

    // Source range this clip uses.
    const srcA = clip.sourceIn;
    const srcB = clip.sourceIn + (clipEndSec - clipStartSec) * per;
    let a = Math.max(bufStart, srcA);
    let b = Math.min(bufEnd, srcB);
    // …clipped to what the session will actually play, and to what a compound clip shows of it.
    const sessFrom = clip.reverse
      ? srcB - (Math.min(this.soundsTo, clipEndSec, v.winTo) - clipStartSec) * per
      : srcA + (Math.max(s.startSec, clipStartSec, v.winFrom) - clipStartSec) * per;
    const sessTo = clip.reverse
      ? srcB - (Math.max(s.startSec, clipStartSec, v.winFrom) - clipStartSec) * per
      : srcA + (Math.min(this.soundsTo, clipEndSec, v.winTo) - clipStartSec) * per;
    a = Math.max(a, Math.min(sessFrom, sessTo));
    b = Math.min(b, Math.max(sessFrom, sessTo));
    const played = this.ctxTime(clipStartSec + (clip.reverse ? srcB - bufStart : bufEnd - srcA) / per);
    // A few samples count as well: without them there is a hole where a cut, or the end of a part of an
    // export, comes just behind the beginning of a buffer. Sample for sample, `count` decides below.
    if (b - a < (exact ? 1e-9 : 0.5 / wb.buffer.sampleRate)) return played;

    let buffer = wb.buffer;
    let offset = a - bufStart;
    // Timeline time at which sample `a` (forward) or `b` (reverse) is heard.
    let tl = clipStartSec + (a - srcA) / per;
    if (clip.reverse) {
      buffer = reversed(this.ctx, wb.buffer);
      offset = bufEnd - b;
      tl = clipStartSec + (srcB - b) / per;
    }
    const node = this.ctx.createBufferSource();
    node.buffer = buffer;
    node.playbackRate.value = per * s.rate;
    node.connect(v.door);
    let when = this.ctxTime(tl);
    let dur = b - a;
    const endAt = when + dur / (per * s.rate);
    // Audio at the context's own rate and at normal speed can be played sample for sample, but
    // only from a whole sample of the buffer at a whole sample of the output. Started in between
    // (a clip on a 29.97 fps frame, an in-point between samples) every sample is interpolated
    // from its neighbours instead and the treble goes. So the voice as a whole moves by the
    // fraction of a sample that puts its first buffer on the grid (at most 10 µs at 48 kHz), and
    // the buffers after it, which follow at whole-sample distances, land there as well.
    const rate = this.ctx.sampleRate;
    if (exact) {
      // A voice that lies exactly half-way between two samples (44.1 kHz at 24 fps does that on
      // every other frame) has to fall the same way each time it is scheduled, or the chunks of an
      // export would not join: rounding noise must not decide. So the edges of what plays round
      // half up and the position rounds half down, each with room to spare.
      const first = Math.floor(offset * rate + 0.5 + HALF_SAMPLE_BIAS);
      const count = Math.floor((offset + dur) * rate + 0.5 + HALF_SAMPLE_BIAS) - first;
      // The sample at the edge is that of the buffer beside it, or of what plays there.
      if (count <= 0) return played;
      const at = (when + (first / rate - offset)) * rate;
      v.nudge ??= Math.floor(at + 0.5 - HALF_SAMPLE_BIAS) - at;
      const sample = at + v.nudge;
      // A buffer whose timestamp is off that grid (containers that round) is left where it is.
      if (Math.abs(sample - Math.round(sample)) < 1e-3) {
        when = Math.round(sample) / rate;
        offset = first / rate;
        // Ends a quarter of a sample short, so that however the end is rounded it is `count`
        // samples that play: neither one more nor one fewer.
        dur = (count - 0.25) / rate;
      }
    }
    const now = this.ctx.currentTime;
    if (when >= now) node.start(when, offset, dur);
    else {
      // Late (decode lag): skip the part that should already have played.
      const late = (now - when) * per * s.rate;
      if (late >= dur) return endAt;
      node.start(now, offset + late, dur - late);
    }
    this.enter(v, Math.max(when, now), when < now);
    this.adopt(v, node);
    return endAt;
  }

  /**
   * Between two buffers of a preview's voice: wait while it is scheduled as far ahead as it need
   * be, and otherwise let the page have a turn once the voices have kept it for a while. Decoded
   * buffers can arrive many at a time, converting them is real work, and the picture is drawn on
   * the same thread.
   */
  private async pace(v: Voice, horizon: () => number): Promise<void> {
    let waited = false;
    while (!v.cancelled && v.scheduledUntil > horizon()) {
      await new Promise((r) => setTimeout(r, 120));
      waited = true;
    }
    if (!waited && performance.now() - this.yieldedAt < SLICE_MS) return;
    if (!waited) {
      await new Promise((r) => setTimeout(r, 0));
      this.turned();
    }
    this.yieldedAt = performance.now();
  }

  /**
   * Between two buffers decoded for the stream of a preview's retimed voice: let the page have a
   * turn once the voices have kept it for a while, as `pace` does between two buffers scheduled.
   * A stream can take seconds of its file before it has a buffer to give, and `pace` is not
   * reached until it has. A voice that was stopped meanwhile reads no further: its read ends
   * here, by an error that `feed` takes for the end of a stopped voice.
   */
  private async turn(v: Voice): Promise<void> {
    if (v.cancelled) throw new Error('the voice was stopped');
    this.worked();
    if (performance.now() - this.yieldedAt < SLICE_MS) return;
    await new Promise((r) => setTimeout(r, 0));
    this.turned();
    this.yieldedAt = performance.now();
  }

  /**
   * The sound of a file for a preview's retimed voice: as it is, with each buffer noted by `came`
   * when it comes, the second of the file at which it ends. The buffers of the stream are no
   * measure of how the read goes: many of the file's go into one, and none is given before.
   */
  private reading(sound: Sounding, came: (end: number) => void): Sounding {
    return {
      get rate() {
        return sound.rate;
      },
      async *buffers(from, to, report, read) {
        for await (const wb of sound.buffers(from, to, report, read)) {
          came(wb.timestamp + wb.duration);
          yield wb;
        }
      },
    };
  }

  /**
   * How much sound (seconds of the mix) the decoder of a voice that is behind the playhead has
   * still to give before the voice is heard there. That is what lies between what it has given and
   * the playhead, which moves on. A voice that plays backwards needs all that it plays instead,
   * and no more however long that takes.
   */
  private short(v: Voice): number {
    const now = this.ctx.currentTime;
    if (!v.read) return now - Math.max(v.due!, v.scheduledUntil);
    return (v.clip.reverse ? 0 : now) + v.read.needs - v.read.at;
  }

  /**
   * Whether a voice is behind the playhead because of the page, and will stay there. A decoder in
   * the page gives one packet for each turn it gets, and a page that has always the next frame to
   * draw gives it one turn a frame (see `offpage.ts`). Where a packet is shorter than that, each
   * buffer is over before it can be scheduled, and the one after it by more: nothing of the clip
   * would ever be heard.
   *
   * A voice can be late for other reasons, and to begin it anew elsewhere would only make it later
   * then: its file is still on its way from the server, or so many voices play that decoding them
   * is all that the page does. So nothing is said of one whose decoder has hardly begun to give,
   * and any other is watched from one look to the next. The page has to be short of turns meanwhile,
   * and that because something other than sound held it, and the voice must not be about to catch
   * up. What it has read counts for that, whether any of it is scheduled or not.
   *
   * A decoder takes some twenty turns to give its first, for the file has to be read and the decoder
   * set up. On a page that takes half a second over each frame that is ten seconds, and a short clip
   * is over by then. So a voice whose decoder has given nothing is left behind as well, once the page
   * has been short of turns for long enough (`UNHEARD`), and at more than one look: a page can stand
   * still once and have all the time it needs from then on. That goes for a file on this device
   * alone. One that is read from a server may be what the voice waits for, however busy the page is,
   * and a worker would ask for it once more.
   */
  private leftBehind(v: Voice): boolean {
    const now = this.ctx.currentTime;
    if (v.due === null || !v.feeding || now < v.due || now <= v.scheduledUntil) {
      v.behind = v.starved = null;
      // It has caught up, and the worker is ready for a place that it is past: no use any more.
      if (v.warming?.there && v.readTo > v.warming.to) {
        v.warming.stop();
        v.warming = null;
      }
      return false;
    }
    const seen = v.behind;
    if (seen && now - seen.at < KEPT_BACK) return false;
    this.turned();
    const short = this.short(v);
    v.behind = { at: now, short, turns: this.turns, held: this.held };
    this.countTurns();
    if (!seen) return false;
    const watched = now - seen.at;
    const busy = this.turns - seen.turns < TURNS && this.held - seen.held > (watched * 1000 * 2) / 3;
    if (v.begun === null && !v.failing) {
      const since = v.starved;
      v.starved = busy && !v.far ? (since ?? seen.at) : null;
      return v.starved !== null && since !== null && now - since >= UNHEARD;
    }
    if (v.begun !== null && now - v.begun < JUST_BEGUN) return false;
    const gained = seen.short - short;
    return busy && gained * SOON < short && gained < watched * FAST;
  }

  /**
   * Whether the worker can go on with a voice that is left behind. With a file that is at hand it
   * can, at once. One that is read from a server it has to open and ask for anew, which takes
   * seconds, and a page is often busy for a moment only, as when a play begins: its own decoder has
   * caught up long before. So the worker reads on from where the voice is while the page does, and
   * takes over if the voice is still left behind when it has the sound.
   */
  private takesOver(v: Voice): boolean {
    if (!v.far || v.failing) return true;
    v.warming ??= warm(v.far, v.readTo);
    return v.warming.there;
  }

  /** The page has a turn for the mixer. */
  private turned(): void {
    const now = performance.now();
    const since = now - this.turnedAt;
    if (since > HELD_MS) this.held += since;
    this.turnedAt = now;
  }

  /** The time since the last turn went into sound: nothing else held the page. */
  private worked(): void {
    this.turnedAt = performance.now();
  }

  /**
   * Counts the page's turns from here on, up to `TURNS` of them. Those that follow at once, on a
   * page that has nothing else to do, count as one a millisecond: a packet takes about as long.
   */
  private countTurns(): void {
    this.turnsWanted = this.turns + TURNS;
    if (this.counting) return;
    this.counting = true;
    let last = performance.now();
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      this.turned();
      if (this.turnedAt - last >= 1) {
        last = this.turnedAt;
        this.turns++;
      }
      if (this.turns < this.turnsWanted) port2.postMessage(null);
      else {
        this.counting = false;
        port1.close();
      }
    };
    port2.postMessage(null);
  }

  /** Keep a voice's buffers scheduled up to `horizon` (context time). */
  private async feed(v: Voice, horizon: () => number): Promise<void> {
    if (v.feeding || v.done || v.cancelled || performance.now() < v.retryAt) return;
    v.feeding = true;
    let clip = v.clip;
    const project = this.project!;
    const session = this.session!;
    const assetId = clip.assetId;
    // For a voice that is not heard as it is read: how much more of the stream it needs than what
    // lies up to the place that is heard, and what notes that it was read up to `source`.
    let ahead = 0;
    let took: (source: number) => void = () => {};
    try {
      let opened = assetId ? await this.sinkFor(assetId) : null;
      if (v.cancelled) return;
      if (opened === 'missing' && this.realtime) {
        // Keep the voice and let a later pump ask again: its file may arrive while this plays.
        v.retryAt = performance.now() + RETRY_MS;
        return;
      }
      if (!opened || typeof opened === 'string') {
        if (opened && assetId) this.tell(v, { assetId, reason: opened });
        v.done = true;
        return;
      }
      // A clip on a speed ramp, and one that keeps its pitch at another speed, is retimed: it
      // plays as a clip at normal speed over the stream, its file's sound on the clip's own clock.
      // From here on `clip` and `opened` are that clip and that stream, and all that follows,
      // which is written for a file read at one speed, reads the stream at speed 1. Pitch is kept
      // from a tenth of the speed to ten times, which is what the stretcher is made for: beyond
      // that it follows the speed. Every other voice is left as it is.
      const own = sourcePerFrame(clip, project) * this.fps;
      // What notes how far the file has been read, for a voice whose buffers do not come as the
      // file gives them.
      let noted = (_end: number): void => {};
      let streamed = false;
      const { start } = opened;
      const file = (): Sounding => {
        const { sound } = opened as OpenAudio;
        if (streamed || !this.realtime) return sound;
        streamed = true;
        return this.reading(sound, (end) => {
          this.turned();
          v.begun ??= this.ctx.currentTime;
          v.readTo = end;
          noted(end);
        });
      };
      const turn = this.realtime ? () => this.turn(v) : undefined;
      // Clear voice comes before all that retimes: a noise is steady in its file, and a hum has one pitch there.
      const print = clip.freeze ? null : this.printOf(clip);
      v.noisy = !clip.freeze && clip.clearVoice > 0 && !print;
      if (print?.places.length) {
        const sound = new Cleaned(file(), start, print, clip.clearVoice, streamBuffer, turn);
        opened = { ...opened, sound };
        ahead = cleanAhead(print);
        noted = (end) => took(end - start);
      }
      const keeps =
        clip.keepPitch === true && Math.abs(own - 1) >= 1e-9 && own > 0.1 - 1e-9 && own < 10 + 1e-9;
      if (!clip.freeze && (clip.ramp || keeps)) {
        const map = timeMap(clip);
        const sourceIn = map.stream(clip.sourceIn);
        // An in point that the clip's clock reaches at no time is no place in any file: such a
        // clip has nothing to play. No reader of projects lets one through.
        if (!Number.isFinite(sourceIn)) {
          v.done = true;
          return;
        }
        v.as = clip = { ...clip, speed: 1, ramp: null, keepPitch: null, sourceIn };
        const sound = new Retimed(file(), start, map, v.clip.keepPitch === true, streamBuffer, turn);
        opened = { ...opened, sound, start: 0 };
        // What the noise is told from goes by at the speed at which the clip begins, if not at another.
        ahead = sound.ahead + ahead / Math.max(0.1, map.speed(sourceIn));
        noted = (end) => took(map.stream(end - start));
      }
      const per = sourcePerFrame(clip, project) * this.fps;
      const clipStartSec = framesToSeconds(clip.start, project.settings);
      const clipEndSec = framesToSeconds(clipEnd(clip), project.settings);
      // A voice can start long after the session was anchored: the mix was rebuilt for an edit, or
      // its file has only just become available. Decoding from the anchor would then produce
      // minutes of sound that is thrown away as already played before anything is heard.
      const nowTl = this.realtime
        ? session.startSec + (this.ctx.currentTime - session.t0) * session.rate
        : session.startSec;
      const fromTl = Math.max(session.startSec, clipStartSec, nowTl, v.winFrom);
      const toTl = Math.min(this.soundsTo, clipEndSec, v.winTo);
      if (toTl <= fromTl) {
        v.done = true;
        return;
      }
      const srcB = clip.sourceIn + (clipEndSec - clipStartSec) * per;
      const srcFrom = clip.reverse
        ? srcB - (toTl - clipStartSec) * per
        : clip.sourceIn + (fromTl - clipStartSec) * per;
      const srcTo = clip.reverse
        ? srcB - (fromTl - clipStartSec) * per
        : clip.sourceIn + (toTl - clipStartSec) * per;
      if (this.realtime && !this.crowded && opened.offPage?.usable) {
        v.due = this.ctxTime(fromTl);
        v.far = opened.offPage.far ? opened.offPage : null;
        if (clip.reverse || streamed) {
          const speed = per * session.rate;
          const base = clip.reverse ? 0 : v.due;
          ahead /= speed;
          // A read of a stream can begin as far before the place that is heard as it goes on after.
          const read = { at: base - ahead, needs: ahead + (clip.reverse ? (srcTo - srcFrom) / speed : 0) };
          v.read = read;
          took = (source) => {
            const at = base + (source - srcFrom) / speed;
            if (at > read.at) read.at = at;
          };
        }
      }
      // Converted sound is made from the samples around each position, so the first and the last
      // of it need the source a little beyond what plays: what really is there, not silence. A
      // file can decode to another rate than it declares (a stream that doubles its rate in the
      // decoder), which is known once a buffer of it has been seen.
      const rate = opened.sound.rate ?? opened.rate;
      const speed = per * session.rate;
      const step = (speed * rate) / this.ctx.sampleRate;
      const around =
        this.passes(rate, speed) || !this.converting(step) ? 0 : (resampleReach(step) + 1) / rate;
      const from = srcFrom - around + opened.start;
      const to = srcTo + around + opened.start;
      // In a render made in chunks the clip's sound comes out of one decode of all that the render
      // plays of it, `[low, high)`. The chunk after this one starts its pre-roll before this one
      // ends, and asks again for what is played from there on (taken a little earlier here, so that
      // rounding in where a chunk begins never has it ask for more than was kept).
      const next = Math.max(session.endSec - (this.runs?.lookBack ?? 0) - 0.1, clipStartSec);
      const again = clip.sourceIn + (next - clipStartSec) * per - around + opened.start;
      // The render may end before the clip does. It goes at least as far as this chunk.
      const lastTl = Math.min(Math.max(this.runs?.endSec ?? Infinity, session.endSec), clipEndSec, v.winTo);
      const played = (lastTl - clipStartSec) * per;
      // Of a clip that a compound clip shows from somewhere after its start, what lies before
      // that is played in no chunk: where its sound begins, forwards and backwards.
      const cut = v.winFrom > clipStartSec;
      const head = cut ? clip.sourceIn + (v.winFrom - clipStartSec) * per : clip.sourceIn;
      const tail = cut ? srcB - (v.winFrom - clipStartSec) * per : srcB;
      const low = (clip.reverse ? srcB - played : head) - around + opened.start;
      const high = (clip.reverse ? tail : clip.sourceIn + played) + around + opened.start;
      // Where what is played of the clip ends in its file: what this voice plays, or in a render
      // made in chunks all that the render plays, which one decode serves. A decoder reads a few
      // packets beyond what it is asked for, and can fail on one behind that end. Nothing that is
      // played is lost to that, and a play that goes so far meets it again and says where. Nor is
      // what a preview goes down in behind the end of its range missed by anybody.
      const behind = clip.reverse ? 0 : Math.max(0, toTl - session.endSec) * per;
      const reach = this.runs ? high - around : srcTo - behind + opened.start;
      const report: Report = ({ lost: said, from: source, cause, cut: ended }) => {
        if (v.cancelled || !assetId) return;
        // Less than half a sample short of that end is the end, rounded.
        if ((source - reach) * rate > -0.5) return;
        // Where a clip that plays forwards falls silent. Backwards, what is lost is heard up to
        // that place, not from it, and where it begins is not known here.
        const heard = clipStartSec + (source - opened.start - clip.sourceIn) / per;
        // Where a file ends that was cut off is known, and the preview says that also when it was
        // begun behind it: else it would name whatever place it happened to have come to. What is
        // rendered from there on lacks its sound from its beginning.
        const least = ended && this.realtime ? Math.max(clipStartSec, v.winFrom) : fromTl;
        const at = clip.reverse ? undefined : Math.min(Math.max(heard, least), toTl);
        // Backwards, what a decoder that stopped could not give is played first, and what it had
        // given by then follows in its place: a stretch of the clip is silent, not the rest of it.
        const lost = clip.reverse && said === 'rest' ? 'stretch' : said;
        this.tell(v, { assetId, reason: 'decode-error', lost, at, cause, ...(ended && { cut: ended }) });
      };
      const buffers = this.runs
        ? this.runs.of(clip, v.key).read(opened.sound, from, to, again, low, high, clip.reverse, report)
        : inSequence(opened.sound.buffers(from, to, report, v));

      if (clip.reverse) {
        // Reverse playback needs the buffers in descending order: collect, then schedule backwards.
        const all: WrappedAudioBuffer[] = [];
        for await (const wb of buffers) {
          if (v.cancelled) return;
          if (streamed || v.as) this.worked();
          else {
            this.turned();
            v.begun ??= this.ctx.currentTime;
            v.readTo = wb.timestamp + wb.duration;
            took(v.readTo - opened.start);
          }
          all.push(wb);
          if (all.length > 20000) break;
        }
        // All of it is there: nothing more is waited for.
        v.due = null;
        for (let i = all.length - 1; i >= 0; i--) {
          if (v.cancelled) return;
          v.scheduledUntil = this.scheduleBuffer(v, all[i], opened.start);
          if (this.realtime) await this.pace(v, horizon);
        }
      } else {
        for await (const wb of buffers) {
          if (v.cancelled) return;
          // The buffers of a stream are made here, out of ones that were noted when they came.
          if (streamed || v.as) this.worked();
          else {
            this.turned();
            v.begun ??= this.ctx.currentTime;
            v.readTo = wb.timestamp + wb.duration;
          }
          v.scheduledUntil = this.scheduleBuffer(v, wb, opened.start);
          if (this.realtime) await this.pace(v, horizon);
        }
      }
      this.endConversion(v);
      v.done = true;
    } catch (err) {
      if (!v.cancelled) {
        // Not a decoder that failed, which `Sound` deals with: the file went away under the
        // voice, the server did, or the voice could not be scheduled.
        console.warn(`[audio] ${assetId}: the clip’s sound stopped`, err);
        if (assetId)
          this.tell(
            v,
            err instanceof ConnectionLost
              ? { assetId, reason: 'unreachable', lost: 'stretch' }
              : { assetId, reason: 'decode-error', lost: 'rest', cause: describeCause(err) },
          );
        this.endConversion(v);
      }
      v.done = true;
    } finally {
      v.feeding = false;
    }
  }

  /**
   * The clips of the timeline being played that take the sound of the plan's bus `key` to the
   * master: the outermost of the compound clips it is a track of, with every other piece of that
   * one's run. None for a track of the timeline itself.
   */
  private topsOf(key: string): readonly AudioSend[] {
    const plan = audioPlan(this.project!);
    let tops: readonly AudioSend[] = [];
    for (let bus = busesOf(plan).get(key); bus && bus.into !== null;) {
      const pieces = piecesOf(plan, bus.into);
      if (!pieces.length) break;
      tops = pieces;
      bus = busesOf(plan).get(pieces[0].into);
    }
    return tops;
  }

  /**
   * Report sound that a voice is without. It is reported under the clip of the timeline being
   * played: a clip inside a compound clip is not on that timeline, and whoever hears of the
   * trouble looks the clip up there.
   *
   * A voice of a run is heard through one piece after the other, and each of them is such a clip.
   * Its trouble is reported under the pieces in whose frames it lies: a stretch that is lost under
   * the piece it begins in, and what is lost from some place on, or altogether, under every piece
   * the voice is heard through from there on, for each from where that piece begins to be without
   * it. Where the place cannot be said, that is every piece the voice is heard through.
   */
  private tell(v: Voice, problem: Omit<AudioProblem, 'clipId' | 'key'>): void {
    const settings = this.project!.settings;
    const say = (clipId: string, told: Omit<AudioProblem, 'clipId' | 'key'>, to: number): void => {
      const all: AudioProblem = { clipId, ...told };
      if (v.key !== clipId) all.key = v.key;
      this.onProblem?.(all, framesToSeconds(to, settings));
    };
    const pieces = this.topsOf(v.bus);
    if (pieces.length < 2) {
      say(pieces[0]?.clip.id ?? v.top, problem, v.to);
      return;
    }
    // The frame the lost sound begins in. Rounding noise below a frame's own time is that frame.
    const frame = problem.at === undefined ? null : Math.floor(problem.at * this.fps + 1e-6);
    const through = pieces.filter((piece) => Math.max(piece.from, v.from) < Math.min(piece.to, v.to));
    let lies = through.filter((piece) => frame === null || frame < Math.min(piece.to, v.to));
    if (frame !== null && problem.lost === 'stretch') lies = lies.slice(0, 1);
    // Lost where no piece lets the voice be heard: said under the last that does, or the first of all.
    if (!lies.length) lies = [through[through.length - 1] ?? pieces[0]];
    for (const piece of lies) {
      const begins = Math.max(piece.from, v.from);
      const later = frame !== null && frame < begins && problem.lost !== 'stretch';
      say(
        piece.clip.id,
        later ? { ...problem, at: framesToSeconds(begins, settings) } : problem,
        Math.min(piece.to, v.to),
      );
    }
  }

  // ─────────────────────────────────────────────────────────── public API ──

  /** Begin (or restart) playback of `project` according to `session`. */
  start(project: Project, session: Session): void {
    const jumped = this.realtime && this.session !== null;
    this.stop();
    this.jumped = jumped;
    this.project = project;
    this.session = session;
    this.fps = project.settings.fpsNum / project.settings.fpsDen;
    // The noise of all that is to come is listened to from now on, so that it is known by then.
    if (this.realtime) for (const id of clearVoiceFiles(project)) this.hearing?.print?.(id);
    this.lookAround(session.startSec);
    this.syncTracks(project, true);
    this.syncSends(project, true);
    this.letGo();
    this.patchTracks();
  }

  /**
   * Make sure every clip that sounds between now and `aheadSec` seconds from now has a voice with
   * buffers scheduled. Call periodically during playback. In offline mode resolves when everything
   * in the session range is scheduled.
   */
  async pump(aheadSec = 2): Promise<void> {
    const project = this.project;
    const session = this.session;
    if (!project || !session) return;
    const ctx = this.ctx;
    const nowTl = this.realtime ? this.timelineSec(ctx.currentTime) : session.startSec;
    // Rendered to its end, a clip that begins there has not a sample in the result, and none is
    // missing from it. The end is a sum, which can come out a hair past the frame the clip begins on.
    const untilTl = this.realtime
      ? Math.min(session.endSec, nowTl + aheadSec * session.rate)
      : session.endSec - 0.5 / ctx.sampleRate;
    const horizon = () => ctx.currentTime + aheadSec;
    if (this.realtime && nowTl > this.near.from + PIECES_WITHIN + PIECES_EVERY) {
      // It has played on: what comes near gets its gains, and what is long past loses them.
      this.lookAround(nowTl);
      this.syncSends(project, false);
      this.letGo();
      this.patchTracks();
    }
    if (this.realtime) {
      this.writeOn(nowTl);
      this.clearAway();
    }
    const jobs: Promise<void>[] = [];
    for (const entry of audioPlan(project).voices) {
      const a = framesToSeconds(entry.from, project.settings);
      const b = framesToSeconds(entry.to, project.settings);
      if (b <= nowTl || a >= untilTl) continue;
      let v = this.voices.get(entry.key);
      if (v && this.leftBehind(v) && this.takesOver(v)) {
        this.crowded = true;
        // Nothing of it is scheduled that is not over: it begins anew from where the playhead is.
        // But not while its decoder fails, which would only be found out again. That decoder is
        // started further and further on, and from here on it is the worker's.
        if (!v.failing) {
          this.killVoice(v);
          this.voices.delete(entry.key);
          v = undefined;
        }
      }
      if (!v) {
        const made = this.makeVoice(entry);
        if (!made) continue;
        v = made;
        this.voices.set(entry.key, v);
        this.automate(v, this.realtime ? ctx.currentTime : 0);
      }
      if (v.noisy) this.printOf(v.clip);
      jobs.push(this.feed(v, horizon));
    }
    if (!this.realtime) await Promise.all(jobs);
  }

  /** Apply project edits while playing. Returns true when a full restart is required. */
  update(project: Project): boolean {
    const prev = this.project;
    this.project = project;
    if (!prev || !this.session) return false;
    this.syncTracks(project, false);
    this.syncSends(project, false);
    this.letGo();
    this.patchTracks();
    let restart = false;
    const plan = audioPlan(project);
    const planned = this.voices.size ? voicesOf(plan) : null;
    for (const [key, v] of this.voices) {
      // A voice is the same voice while the plan has it under its key, playing the same stretch
      // of the same file at the same place into the same track. A clip inside a compound clip is
      // such a voice once for each clip that shows it, and it is the same object from plan to plan
      // until it changes or is shown elsewhere.
      const next = planned!.get(key);
      if (
        !next ||
        structuralKey(next.clip) !== structuralKey(v.clip) ||
        next.bus !== v.bus ||
        next.from !== v.from ||
        next.to !== v.to
      ) {
        restart = true;
        continue;
      }
      const edges = edgesOf(plan, next);
      if (next.clip !== v.clip || !deepEqual(edges, v.edges)) {
        v.clip = next.clip;
        v.edges = edges;
        // The pan it was given is void from now on, as its envelope is: a ramp left standing
        // would carry the sound on to where the clip no longer sends it.
        v.pan.pan.cancelScheduledValues(Math.max(0, this.ctx.currentTime));
        this.automate(v, this.ctx.currentTime);
      }
    }
    // New or newly audible clips are picked up by the next pump().
    if (audibleKey(prev) !== audibleKey(project)) restart = true;
    return restart;
  }

  /**
   * What is played goes on to `endSec` of the timeline from now on. Returns true when a full restart
   * is required: for a voice that was to break off at the end there was, or that goes on past the
   * new one. Whatever is over before either of them plays on as it is, and what comes after it is
   * picked up by the next pump().
   */
  endAt(endSec: number): boolean {
    const { session, project } = this;
    if (!session || !project) return true;
    const nearer = Math.min(session.endSec, endSec);
    session.endSec = endSec;
    for (const v of this.voices.values()) if (framesToSeconds(v.to, project.settings) > nearer) return true;
    return false;
  }

  /** Drop the cached decoder for an asset whose backing file changed. */
  forget(assetId: string): void {
    this.sinks.delete(assetId);
  }

  /** Stop playing. What a preview plays is over a moment later, so that it does not click. */
  stop(): void {
    if (this.realtime && this.session) this.leave();
    else for (const v of this.voices.values()) this.killVoice(v);
    this.voices.clear();
    this.session = null;
  }

  /**
   * Bring the project's fader and its limiter in line with `project` for what is played into `master`
   * from outside, such as pieces of the mix: only for what `start` begins does the graph see to that
   * itself. With `quiet` nothing sounds at the moment, and they are there at once.
   */
  syncMaster(project: Project, quiet: boolean): void {
    this.end?.sync(project, quiet);
  }

  /** Peak level (linear) of the master bus, per channel. */
  masterLevels(): [number, number] {
    if (!this.end) return [0, 0];
    const [left, right] = this.end.analysers;
    return [this.peak(left), this.peak(right)];
  }

  trackLevel(trackId: string): number {
    const n = this.tracks.get(trackId);
    return n?.analyser ? this.peak(n.analyser) : 0;
  }

  private peak(a: AnalyserNode): number {
    a.getFloatTimeDomainData(this.meterBuf);
    let p = 0;
    for (let i = 0; i < this.meterBuf.length; i++) {
      const v = Math.abs(this.meterBuf[i]);
      if (v > p) p = v;
    }
    return p;
  }

  dispose(): void {
    for (const v of this.voices.values()) this.killVoice(v);
    this.voices.clear();
    this.clearAway(true);
    this.session = null;
    this.master.disconnect();
    this.end?.dispose();
    this.silence?.stop();
    this.silence?.disconnect();
    this.awake.clear();
    this.tracks.clear();
    this.sends.clear();
    this.fed.clear();
    this.sinks.clear();
  }
}

/** Every node of a track. */
const nodesOf = (n: TrackNodes): AudioNode[] => [
  n.input,
  n.low,
  n.mid,
  n.high,
  n.comp,
  n.makeup,
  ...(n.duck ? [n.duck] : []),
  n.fader,
  n.pan,
];

const audibleKey = (p: Project): string => Array.from(audibleTracks(p)).sort().join(',');

/** One buffer of a stream that is made here, as the mixer plays it; `channels` are the buffer's own. */
export function streamBuffer(channels: Float32Array<ArrayBuffer>[], rate: number): AudioBuffer {
  const buffer = new AudioBuffer({
    numberOfChannels: channels.length,
    length: channels[0].length,
    sampleRate: rate,
  });
  channels.forEach((samples, c) => buffer.copyToChannel(samples, c));
  return buffer;
}

const reverseCache = new WeakMap<AudioBuffer, AudioBuffer>();

function reversed(ctx: BaseAudioContext, src: AudioBuffer): AudioBuffer {
  let out = reverseCache.get(src);
  if (out) return out;
  out = ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
  for (let c = 0; c < src.numberOfChannels; c++) {
    const data = new Float32Array(src.length);
    src.copyFromChannel(data, c);
    data.reverse();
    out.copyToChannel(data, c);
  }
  reverseCache.set(src, out);
  return out;
}

/** What `work` comes to, or the reason `signal` was aborted with as soon as it is. */
export function unlessAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/**
 * Render a stretch of the project's audio offline. A short pre-roll is rendered and discarded so
 * filters and compressors have settled by the first returned sample. `onProblem` hears about every
 * clip in the stretch whose sound is missing from the result.
 *
 * The result holds `durationSec` rounded to whole samples, the first of them at `startSec`. Chunks
 * rendered one after the other at whole-sample distances (an export) therefore share one sample
 * grid and join without a sample missing or added, wherever the first of them starts. Give such
 * chunks, in order, the same `runs`, made for the time at which the last of them ends: every clip
 * is then decoded in one pass over all of them, and sound from a lossy codec joins at the seams as
 * well (see `AudioRuns`). Dispose of it at the end.
 *
 * With a `library` that has patience, sound whose server cannot be reached is given up on, and
 * reported. Aborting `signal` ends the render with its reason, whatever it is waiting for.
 *
 * Tracks that go down while somebody speaks do so by what `hearing` knows, and so does Clear voice: have
 * it know the `speechFiles` of the project and the noise of its `clearVoiceFiles` first. The result is
 * the mix before the master, without the project's fader and its limiter (see `mastered.ts`).
 */
export async function renderAudioChunk(
  project: Project,
  library: MediaLibrary,
  startSec: number,
  durationSec: number,
  sampleRate: number,
  preRollSec = 0.5,
  onProblem?: (problem: AudioProblem) => void,
  runs?: AudioRuns,
  signal?: AbortSignal,
  hearing?: Listener,
): Promise<AudioBuffer> {
  // A whole number of samples of pre-roll, so that sample 0 of the result is the one at `startSec`
  // even when there is less than `preRollSec` of timeline before it.
  const start = startSec * sampleRate;
  let skip = Math.floor(Math.min(preRollSec * sampleRate, start));
  // A compressor sets its gain once for so many samples, counted from where the render begins. Counted
  // from the start of the timeline it does so at the same places in every chunk, and does not jump at a seam.
  skip += Math.floor(start - skip + HALF_SAMPLE_BIAS) % BLOCK;
  const pre = skip / sampleRate;
  const length = Math.max(1, Math.round(durationSec * sampleRate));
  const ctx = new OfflineAudioContext(2, skip + length, sampleRate);
  if (runs) runs.lookBack = preRollSec + BLOCK / sampleRate;
  const graph = new AudioGraph(ctx, library, false, runs);
  graph.hearing = hearing ?? null;
  // A clip that ends where the result begins is in the pre-roll only, played for what it leaves
  // in filters and compressors. Not a sample of it is in the result, so none is missing from it.
  graph.onProblem = (problem, end) => {
    if ((end - startSec) * sampleRate >= 0.5) onProblem?.(problem);
  };
  graph.start(project, {
    startSec: Math.max(0, startSec - pre),
    t0: 0,
    rate: 1,
    endSec: startSec + durationSec,
  });
  let rendered: AudioBuffer;
  try {
    await unlessAborted(graph.pump(), signal);
    rendered = await ctx.startRendering();
  } finally {
    graph.dispose();
  }
  if (skip === 0) return rendered;
  const out = new AudioBuffer({ numberOfChannels: 2, length, sampleRate });
  for (let c = 0; c < 2; c++) {
    out.copyToChannel(rendered.getChannelData(c).subarray(skip), c);
  }
  return out;
}

/**
 * Does anything in the project make sound? A clip of the timeline that plays a file does, and a
 * compound clip that has such a clip in what it shows, however deep: whatever the project's plan
 * has a voice for. With a `span` it is asked of those frames alone, `out` exclusive.
 */
export function hasAudibleAudio(project: Project, span?: { in: number; out: number }): boolean {
  const lies = (from: number, to: number): boolean => !span || (from < span.out && to > span.in);
  if (audioPlan(project).voices.some((v) => lies(v.from, v.to))) return true;
  // An audio clip that has lost its file is silent, and yet counts: the export of a timeline that
  // has nothing else on its audio tracks has always had a (silent) sound track.
  const audible = audibleTracks(project);
  return Object.values(project.clips).some(
    (c) =>
      c.type === 'audio' &&
      c.seqId == null &&
      c.enabled &&
      !c.audioMuted &&
      audible.has(c.trackId) &&
      lies(c.start, c.start + c.duration),
  );
}
