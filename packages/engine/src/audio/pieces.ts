/**
 * What is heard while the playhead is taken from frame to frame, dragged, or sent backwards.
 *
 * The mixer in `graph.ts` plays forwards, each clip from its own decoder. Here the finished mix is
 * drawn instead, a quarter of a second at a time and with the export's own function, and pieces of
 * it are played: a single frame, a stretch backwards or slowed down, or short pieces from wherever
 * the playhead is. Muted tracks, effects, fades and music that goes down for speech are therefore
 * right without anything having to be said about them here.
 *
 * Positions are samples of the mix, counted from the start of the timeline.
 */
import { audioPlan, soundsTheSame, type Project } from '@tandem/core';
import type { MediaLibrary } from '../media/library';
import { ConnectionLost, Patience } from '../media/patience';
import { renderAudioChunk } from './graph';
import type { Listener } from './speech';

/** What is drawn at a time, in seconds. */
const BLOCK = 0.25;
/** Drawn in front of a block and thrown away, for filters to have settled, and for compressors. */
const PRE_ROLL = 0.1;
const PRE_ROLL_COMPRESSED = 0.2;
/** Drawn on either side of a block, for the next one to be faded into. */
const MARGIN = 0.005;
/** This many blocks are kept: three seconds of sound, 1.2 MB. */
const KEPT = 12;
/** How long a piece fades in and out where nothing is joined to it. */
const FADE = 0.005;
/** The same for a single frame, which is not much longer than that. */
const STEP_FADE = 0.003;
/** Pieces begin this long after they are asked for: what lies in the past has no beginning. */
const SOON = 0.003;
/** How long the pieces are that a fast or dragged playhead is followed with. */
const PIECE = 0.08;
/** `run` may be late this long after it has begun, before anything is drawn. */
const BEGINNING = 0.3;
/** How far ahead `run` hands over what is played. */
const AHEAD = 1;

/** Each file is waited for this long, in milliseconds, and once one was in vain, only this long. */
const FIRST_WAIT = 300;
const NEXT_WAIT = 60;

const later = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The patience of somebody who takes one step and wants to hear it now. What does not come in a
 * moment is left out of the block that is being drawn, or a server that hangs would keep every
 * other clip silent as well. `came` is called when it is there after all.
 */
class Impatience extends Patience {
  /** How much has been given up on until now. */
  givenUp = 0;
  private owed = 0;

  constructor(private readonly came: () => void) {
    super();
  }

  override async during<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let missed = false;
    const settled = (): void => {
      if (!missed) return;
      this.owed--;
      this.came();
    };
    void work.then(settled, settled);
    const enough = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => {
          missed = true;
          this.owed++;
          this.givenUp++;
          reject(new ConnectionLost());
        },
        this.owed ? NEXT_WAIT : FIRST_WAIT,
      );
    });
    try {
      return await Promise.race([work, enough]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** A stretch of the mix, with the margin on either side. The first one has none in front. */
interface Block {
  sound: AudioBuffer;
  /** The sample it begins at. */
  from: number;
  /** Something in it was not waited for. */
  lacks: boolean;
}

interface Drawing {
  /**
   * Who asked for it last: when nobody waits for it any more it is not begun, and given up if
   * something else is waited for.
   */
  asked: object;
  block: Promise<Block | null>;
}

/** Samples of the mix, and over how many of them they fade in and out. */
interface Stretch {
  from: number;
  to: number;
  backwards: boolean;
  fadeIn: number;
  fadeOut: number;
}

interface Playing {
  source: AudioBufferSourceNode;
  gain: GainNode;
  begins: number;
  ends: number;
  fadeOut: number;
}

export class SoundPieces {
  /** How many blocks have been drawn: work that a test can count. */
  renders = 0;
  /** When the last piece ends that has been handed over, on the clock of the context. */
  until = 0;
  /** For tests: an offline context stands still until everything is there, so nothing is waited for. */
  ahead = AHEAD;
  /** What is known of where somebody speaks, for tracks that go down for it. */
  hearing: Listener | null = null;

  private project: Project | null = null;
  /** By their number, the ones used last at the end. */
  private readonly blocks = new Map<number, Drawing>();
  /** One is drawn after the other: the next one waits for this. */
  private last: Promise<unknown> = Promise.resolve();
  /** The one that is being drawn, and what ends that. */
  private underWay: { k: number; drawing: Drawing; end: AbortController } | null = null;
  /** What was asked for last, by whichever method. Whoever finds another one here has been overtaken. */
  private asked: object | null = null;
  /** Asks for the same again, while it is being done. */
  private again: (() => void) | null = null;
  private readonly playing = new Set<Playing>();
  /** What `hearing` knew when it was last looked at: its version. */
  private heard = -1;
  private readonly patience = new Impatience(() => this.dropLacking());
  /** The library as somebody sees it who does not wait. */
  private readonly view: MediaLibrary;

  constructor(
    private readonly ctx: BaseAudioContext,
    library: MediaLibrary,
    private readonly out: AudioNode,
  ) {
    const { patience } = this;
    this.view = Object.create(library, {
      patience: { value: patience },
      open: {
        value: (id: string) =>
          patience.during(library.open(id, true)).catch((): 'unreachable' => 'unreachable'),
      },
    }) as MediaLibrary;
  }

  // ──────────────────────────────────────────────────────── what is heard ──

  /**
   * One piece from `fromSec`, for a step. It takes over from whatever still sounds the moment it is
   * there, so an arrow that is held down has no gaps.
   */
  once(fromSec: number, seconds: number): void {
    void this.begin(
      () => this.once(fromSec, seconds),
      async (id) => {
        const from = this.sample(fromSec);
        const to = from + this.sample(seconds);
        const blocks = await this.blocksOf(from, to, id);
        if (!blocks || this.asked !== id) return;
        this.again = null;
        this.hush();
        const fade = this.sample(STEP_FADE);
        const stretch = { from, to, backwards: false, fadeIn: fade, fadeOut: fade };
        this.play(blocks, stretch, this.ctx.currentTime + SOON, 1);
      },
    );
  }

  /**
   * Without a gap at `rate`, which lies between -2 and 2: the sound at `fromSec` is heard at
   * `atTime`, on the clock of the context, or would have been when that has passed. At `toSec` it
   * ends. Where the blocks take longer to draw than to play it goes on with single pieces.
   */
  run(fromSec: number, atTime: number, rate: number, toSec = rate < 0 ? 0 : Infinity): void {
    void this.begin(
      () => this.run(fromSec, atTime, rate, toSec),
      async (id) => {
        const { ctx } = this;
        const [n, rateOf] = [this.size, ctx.sampleRate];
        const speed = Math.abs(rate);
        const forward = rate > 0;
        const began = ctx.currentTime;
        // What has gone by since `atTime` cannot be heard any more.
        const gone = Math.max(0, began - atTime);
        const a = Math.max(0, this.sample(fromSec + gone * rate));
        const at = atTime + gone;
        const end = toSec === Infinity ? Infinity : this.sample(toSec);
        const m = this.margin;
        // Where the next block begins to fade in already, it is begun with that one.
        let k = forward ? Math.floor((a + m) / n) : Math.ceil((a - m) / n) - 1;
        for (let first = true; k >= 0; k += forward ? 1 : -1, first = false) {
          let [from, to] = [Math.max(0, k * n - m), (k + 1) * n + m];
          if (first && forward) from = a;
          if (first && !forward) to = a;
          if (forward) to = Math.min(to, end);
          else from = Math.max(from, end);
          if (to <= from) return;
          const block = await this.block(k, id);
          if (this.asked !== id) return;
          const when = at + (forward ? from - a : a - to) / rateOf / speed;
          if (first) this.hush();
          if (!first && when < ctx.currentTime && ctx.currentTime - began > BEGINNING)
            return this.chase((t) => fromSec + (t - atTime) * rate, !forward);
          // Two blocks lie over each other for two margins, and add up to the mix there.
          const fadeIn = first ? this.sample(FADE * speed) : 2 * m;
          if (block)
            this.play([block], { from, to, backwards: !forward, fadeIn, fadeOut: 2 * m }, when, speed);
          while (when - ctx.currentTime > this.ahead) {
            await later(50);
            if (this.asked !== id) return;
          }
        }
      },
    );
  }

  /**
   * Short pieces from wherever the playhead is: `place` says where in the timeline it will be at a
   * time on the clock of the context, in seconds, or null while nothing is to be heard. Nothing is
   * heard while it rests either. How long a piece takes to draw is learnt from the ones before, so a
   * timeline that has much to mix gets fewer of them, and none that comes late.
   */
  chase(place: (atTime: number) => number | null, backwards: boolean): void {
    void this.begin(
      () => this.chase(place, backwards),
      async (id) => {
        const { ctx } = this;
        const length = this.sample(PIECE);
        const fade = this.sample(FADE);
        let end = 0;
        let lead = 0.02;
        let last: number | null = null;
        while (this.asked === id) {
          const now = ctx.currentTime;
          if (end - now > lead + 0.01) {
            await later(5);
            continue;
          }
          const when = Math.max(now + lead, end - FADE);
          const at = place(when);
          if (at === null || at === last) {
            // What still sounds from before is not what is under the playhead.
            if (last === null) this.hush();
            await later(8);
            continue;
          }
          const from = Math.max(0, this.sample(at) - (backwards ? length : 0));
          const blocks = await this.blocksOf(from, from + length, id);
          if (this.asked !== id) return;
          const took = ctx.currentTime - now;
          lead = Math.min(0.4, Math.max(0.015, lead * 0.7, took * 1.2));
          if (last === null) this.hush();
          last = at;
          const begins = Math.max(when, ctx.currentTime + SOON);
          const stretch = { from, to: from + length, backwards, fadeIn: fade, fadeOut: fade };
          if (blocks) this.play(blocks, stretch, begins, 1);
          end = begins + PIECE;
        }
      },
    );
  }

  /** Nothing from here on, neither of what sounds nor of what is still being drawn. */
  stop(): void {
    this.asked = null;
    this.again = null;
    this.hush();
  }

  // ─────────────────────────────────────────────────────── what it is of ──

  /** The timeline that is heard. What has been drawn is kept while the change is not one to be heard. */
  setProject(project: Project): void {
    const before = this.project;
    this.project = project;
    if (!before || before === project || !this.blocks.size) return;
    const [a, b] = [before.settings, project.settings];
    if (
      before.seq !== project.seq ||
      a.fpsNum !== b.fpsNum ||
      a.fpsDen !== b.fpsDen ||
      !soundsTheSame(audioPlan(before), audioPlan(project))
    )
      this.forget();
  }

  /** `hearing` has something new to say, if only how far it is. */
  listened(): void {
    const version = this.hearing?.version ?? -1;
    if (version === this.heard) return;
    this.heard = version;
    if (this.blocks.size) this.forget();
  }

  /** What the mix is made of is not what it was, a file for example: all is drawn afresh. */
  forget(): void {
    this.blocks.clear();
    // What is being heard is of the mix as it was, and up to a second of it has been handed over.
    this.again?.();
  }

  dispose(): void {
    this.stop();
    this.underWay?.end.abort();
    this.blocks.clear();
    this.project = null;
  }

  // ──────────────────────────────────────────────────────── inner workings ──

  private sample(seconds: number): number {
    return Math.round(seconds * this.ctx.sampleRate);
  }

  private get size(): number {
    return this.sample(BLOCK);
  }

  private get margin(): number {
    return this.sample(MARGIN);
  }

  private async begin(again: () => void, work: (id: object) => Promise<void>): Promise<void> {
    if (!this.project) return;
    const id = {};
    this.asked = id;
    this.again = again;
    await work(id);
  }

  /** A block, drawn or as it was kept. Null when it could not be had, or nobody waits for it any more. */
  private block(k: number, asked: object): Promise<Block | null> {
    let drawing = this.blocks.get(k);
    if (drawing) {
      drawing.asked = asked;
      this.blocks.delete(k);
    } else {
      const own: Drawing = { asked, block: Promise.resolve(null) };
      own.block = this.last.then(async () => {
        const block = own.asked === this.asked ? await this.drawn(k, own) : null;
        if (!block && this.blocks.get(k) === own) this.blocks.delete(k);
        return block;
      });
      this.last = own.block;
      drawing = own;
      // Not at once: of two blocks that are waited for, the one being drawn may be the second.
      void Promise.resolve().then(() => this.makeWay());
    }
    this.blocks.set(k, drawing);
    for (const old of this.blocks.keys()) {
      if (this.blocks.size <= KEPT) break;
      this.blocks.delete(old);
    }
    return drawing.block;
  }

  /**
   * What is being drawn holds up what is waited for now. On a slow machine that can be a second, in
   * which nothing would be heard, so it is given up when nobody waits for it.
   */
  private makeWay(): void {
    if (!this.underWay || this.underWay.drawing.asked === this.asked) return;
    const { k, drawing, end } = this.underWay;
    // Whoever comes back to it has it drawn anew.
    if (this.blocks.get(k) === drawing) this.blocks.delete(k);
    end.abort();
  }

  /** The block, or null when it could not be drawn or was given up. */
  private async drawn(k: number, drawing: Drawing): Promise<Block | null> {
    const end = new AbortController();
    this.underWay = { k, drawing, end };
    try {
      return await this.draw(k, end.signal);
    } catch {
      return null;
    } finally {
      this.underWay = null;
    }
  }

  private async draw(k: number, signal: AbortSignal): Promise<Block | null> {
    const { ctx, project, patience } = this;
    if (!project) return null;
    const from = Math.max(0, k * this.size - this.margin);
    const length = (k + 1) * this.size + this.margin - from;
    const before = patience.givenUp;
    // A compressor takes that much longer, and most projects have none.
    const slow = audioPlan(project).buses.some((b) => b.track.compressor?.enabled);
    this.renders++;
    const sound = await renderAudioChunk(
      project,
      this.view,
      from / ctx.sampleRate,
      length / ctx.sampleRate,
      ctx.sampleRate,
      slow ? PRE_ROLL_COMPRESSED : PRE_ROLL,
      undefined,
      // One run through all blocks would decode everything between two places far apart.
      undefined,
      signal,
      this.hearing ?? undefined,
    );
    return { sound, from, lacks: patience.givenUp > before };
  }

  /** Something that was not waited for has come: what was drawn without it is not what one would hear. */
  private dropLacking(): void {
    for (const [k, drawing] of this.blocks)
      void drawing.block.then((block) => {
        if (block?.lacks && this.blocks.get(k) === drawing) this.blocks.delete(k);
      });
  }

  /** The blocks that hold the mix from `from` to `to`, or null when one of them cannot be had. */
  private async blocksOf(from: number, to: number, asked: object): Promise<Block[] | null> {
    const wanted: Promise<Block | null>[] = [];
    for (let k = Math.floor(from / this.size); k * this.size < to; k++) wanted.push(this.block(k, asked));
    const blocks = await Promise.all(wanted);
    const there = blocks.filter((b): b is Block => b !== null);
    return there.length === blocks.length ? there : null;
  }

  /** Play a stretch of the mix at `when`. What of it would lie in the past is left out. */
  private play(blocks: readonly Block[], stretch: Stretch, when: number, speed: number): void {
    const { ctx } = this;
    const perSecond = ctx.sampleRate * speed;
    const lost = Math.max(0, Math.ceil((ctx.currentTime + SOON - when) * perSecond - 1e-6));
    const length = stretch.to - stretch.from - lost;
    if (length <= 0) return;
    const sound = cut(ctx, blocks, lost ? without(stretch, lost, this.sample(FADE * speed)) : stretch);
    const begins = when + lost / perSecond;
    const ends = begins + length / perSecond;
    const source = ctx.createBufferSource();
    source.buffer = sound;
    source.playbackRate.value = speed;
    // Only for when it has to end sooner: how it begins and ends by itself is in its samples.
    const gain = ctx.createGain();
    source.connect(gain).connect(this.out);
    const one: Playing = { source, gain, begins, ends, fadeOut: stretch.fadeOut / perSecond };
    this.playing.add(one);
    source.onended = () => {
      this.playing.delete(one);
      gain.disconnect();
    };
    source.start(begins);
    this.until = Math.max(this.until, ends);
  }

  /** Fade out what sounds, and take back what was to sound later. */
  private hush(): void {
    const now = this.ctx.currentTime;
    this.until = now;
    for (const one of this.playing) {
      const { source, gain, begins, ends, fadeOut } = one;
      const left = ends - now;
      if (begins >= now) {
        source.stop();
        gain.disconnect();
      } else if (left > fadeOut) {
        // It may end sooner than a whole fade takes, and would break off in the middle of that.
        const fade = Math.min(FADE, left);
        gain.gain.setValueAtTime(1, now);
        gain.gain.linearRampToValueAtTime(0, now + fade);
        source.stop(now + fade);
        this.until = Math.max(this.until, now + fade);
      } else {
        // On its way out already.
        this.until = Math.max(this.until, ends);
      }
    }
    this.playing.clear();
  }
}

/** The same without its first `lost` samples, as they are heard, and faded in anew after them. */
function without(stretch: Stretch, lost: number, fadeIn: number): Stretch {
  const { from, to, backwards } = stretch;
  return backwards ? { ...stretch, to: to - lost, fadeIn } : { ...stretch, from: from + lost, fadeIn };
}

/** The samples of a stretch out of the blocks that hold them, as they are heard one after the other. */
function cut(ctx: BaseAudioContext, blocks: readonly Block[], stretch: Stretch): AudioBuffer {
  const { from, to, backwards, fadeIn, fadeOut } = stretch;
  const length = to - from;
  const sound = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const into = sound.getChannelData(c);
    for (const block of blocks) {
      const data = block.sound.getChannelData(c);
      // Where two blocks lie over each other, either will do.
      const first = Math.max(from, block.from);
      const end = Math.min(to, block.from + data.length);
      if (end > first) into.set(data.subarray(first - block.from, end - block.from), first - from);
    }
    if (backwards) into.reverse();
    // Of a fade in and one out at the same place, each does its part.
    for (let i = 0; i < Math.min(fadeIn, length); i++) into[i] *= i / fadeIn;
    for (let i = Math.max(0, length - fadeOut); i < length; i++) into[i] *= (length - i) / fadeOut;
  }
  return sound;
}
