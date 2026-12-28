/**
 * Player: the real-time preview engine.
 *
 * Owns the compositor, the decode sources and the audio graph, and runs the master clock. While
 * playing, the AudioContext is the clock (so picture follows sound, never the other way round); the
 * render loop simply draws whichever frame the clock says is current.
 *
 * It plays the timeline the project it is given shows: the main one, or that of a compound clip
 * that has been opened (`Project.seq`). Frames, the end of the timeline and the range are that
 * timeline's own.
 */
import {
  closedRange,
  everyClip,
  everySequence,
  getEffectDef,
  getLook,
  getTransitionDef,
  isLook,
  keptPlayhead,
  LOOKS,
  pictureFrame,
  playheadLimit,
  resolveFrame,
  secondsToFrames,
  sequenceEnd,
  timelineStart,
  tracksOf,
  framesToSeconds,
  upcomingVideo,
  type EffectDef,
  type FrameDesc,
  type Hearing,
  type ID,
  type MarkedRange,
  type Project,
  type TransitionDef,
} from '@tandem/core';
import { AudioGraph, type AudioProblem } from './audio/graph';
import { LoudnessLog, type LoudnessNow } from './audio/loudnessLog';
import { fetchMaster } from './audio/master';
import { SoundPieces } from './audio/pieces';
import { SpeechFinder } from './audio/speech';
import { Compositor, type LookTrial, type RenderOptions } from './gl/compositor';
import { warmNext } from './gl/effectRunner';
import { MediaLibrary, type MediaResolver } from './media/library';
import { PictureLosses } from './media/losses';
import { SourceManager, type UpcomingClip } from './media/sources';

/** At rest, decoders nothing has used for a while are looked for this often (milliseconds). */
const IDLE_SWEEP_MS = 1000;
/** For how long, from the first picture on, it is measured how often the display shows one (milliseconds). */
const MEASURE_MS = 3000;
/** Longer than this no display takes from one picture to the next: the tab was not on show (milliseconds). */
const NOT_ON_SHOW = 250;
/** How many times between two pictures are left out as too short to be true before one is believed. */
const TOO_SHORT = 4;
/**
 * How long after the last sound the audio device is let go of (milliseconds). Long enough that whoever
 * plays and stops by turns never has to wait for it, and that nothing is left ringing in an equaliser
 * or a compressor, which would be heard with the next sound.
 */
const SOUND_RESTS_MS = 5000;
/** How long the playhead waits for a device that has been let go of, when play is pressed (milliseconds). */
const WAIT_FOR_SOUND_MS = 300;
/** How wide `Player.picture` is: the width of the tiles it is for on a screen of two pixels a point. */
const PICTURE_WIDTH = 192;
/** How fast it goes with a key that is held to creep, and how long that key is held first. */
const CREEP = 0.25;
const CREEP_AFTER_MS = 250;

export type PreviewQuality = 'auto' | 1 | 0.5 | 0.25;

export interface PlayerState {
  playing: boolean;
  /** Playback rate; negative plays backwards. */
  rate: number;
  loop: boolean;
  /** What is marked for editing and for the export, in frames. Playing passes it, unless `loop` is on. */
  range: MarkedRange | null;
  /** What is played instead of the timeline: the marked range, a moment around the playhead, or a way from one frame to another. */
  within: 'range' | 'around' | 'way' | null;
  quality: PreviewQuality;
  muted: boolean;
  volume: number;
  /** The playhead is being dragged (see `scrub`). */
  scrubbing: boolean;
  /** A step and a drag of the playhead are heard. */
  stepSound: boolean;
  falseColor: boolean;
  /** Two pictures are on the canvas side by side, which is twice as wide meanwhile (see `showPair`). */
  paired: boolean;
}

/** One of two pictures that are shown side by side: a frame of a project, which need not be the one that is played. */
export interface PairPicture {
  project: Project;
  frame: number;
}

/** The left picture and the right one. Null is a side with nothing to show, which is black. */
export type PicturePair = readonly [PairPicture | null, PairPicture | null];

export interface PlayerStats {
  /** Frames presented per second, measured. */
  fps: number;
  renderMs: number;
  dropped: number;
  renderWidth: number;
  renderHeight: number;
  passes: number;
}

type Listener = () => void;

export interface PlayerOptions {
  /**
   * The playhead does not leave the picture: it rests on the last frame and not behind it. For
   * looking at one file, where nothing is to be put behind the end.
   */
  stays?: boolean;
}

export class Player {
  readonly library: MediaLibrary;
  stats: PlayerStats = { fps: 0, renderMs: 0, dropped: 0, renderWidth: 0, renderHeight: 0, passes: 0 };
  /**
   * Told about each clip the preview plays without its sound, or without a part of it, as the
   * mixer finds out (see `AudioProblem`). The mixer starts every clip afresh whenever playback
   * starts, jumps or loops, so the same is said again each time the clip is played: whoever
   * listens keeps what it has heard of a clip, not a list.
   */
  onAudioProblem: ((problem: AudioProblem) => void) | null = null;
  private project: Project;
  private state: PlayerState = {
    playing: false,
    rate: 1,
    loop: false,
    range: null,
    within: null,
    quality: 'auto',
    muted: false,
    volume: 1,
    scrubbing: false,
    stepSound: true,
    falseColor: false,
    paired: false,
  };
  private frame = 0;
  /**
   * A stretch that is played once, and the frame the playhead stands on after it. With `back` that
   * is where it stood before, and it goes back there also when playing is stopped in between.
   */
  private passage: { start: number; end: number; rest: number; back: boolean; once?: true } | null = null;
  /** Everything that lives on the graphics context; rebuilt when the context comes back after a loss. */
  private stage: { compositor: Compositor; sources: SourceManager };
  private lost = false;
  private stateListeners = new Set<Listener>();
  private frameListeners = new Set<(frame: number) => void>();
  private readonly drawListeners = new Set<Listener>();
  private raf = 0;
  /** See `dirty`. */
  private due = true;
  private disposed = false;

  private audioCtx: AudioContext | null = null;
  private graph: AudioGraph | null = null;
  /** What is heard of single frames, of a playhead that is dragged, and backwards. */
  private pieces: SoundPieces | null = null;
  private pumpTimer: ReturnType<typeof setInterval> | null = null;
  /** Puts the audio device to sleep when it is due. */
  private restTimer: ReturnType<typeof setTimeout> | null = null;
  /** The device has been put to sleep, or is being put to sleep: its clock says so only later. */
  private soundRests = false;
  /** When play was pressed, for as long as the playhead waits for the device. */
  private waitingSince: number | null = null;
  /** The device did not come in that time. Until it has been there again it is not waited for. */
  private deaf = false;
  /** Runs while a key to creep with is held and has made only its one step. */
  private creepTimer: ReturnType<typeof setTimeout> | null = null;
  /** It was playing when the playhead was taken hold of, and goes on from where it is let go of. */
  private resumes = false;
  /** Something was played while the playhead was held: what is left of the drag is not heard. */
  private outplayed = false;
  /** The playhead has been moved since it was taken hold of, and what lies under it is heard. */
  private chased = false;
  private readonly log = new LoudnessLog();
  /** Who knows where somebody speaks: one that was given, or one of the player's own (see `speech`). */
  private finder: SpeechFinder | null = null;
  private ownFinder: SpeechFinder | null = null;
  private unlisten: (() => void) | null = null;

  /** Clock anchor: at `anchorTime` (seconds on the active clock) the playhead was at `anchorFrame`. */
  private anchorFrame = 0;
  private anchorTime = 0;
  private anchorKind: 'audio' | 'perf' = 'perf';
  /** The frame that the sound was told to go to when it was last begun. */
  private soundGoesTo = 0;
  private lastDrawn = -1;
  private drawn = 0;
  /** The frame that was drawn last, for `picture`. */
  private onView: { project: Project; desc: FrameDesc } | null = null;
  /** The look that is tried on. Kept here since the compositor goes with a lost graphics context. */
  private trial: LookTrial | null = null;
  /** The two pictures that are asked for in place of the timeline (see `showPair`). */
  private pair: PicturePair | null = null;
  /** Playhead at which the clips coming up were last looked for, or -1 when they have to be now. */
  private warmedAt = -1;
  /** Looks for decoders that nothing needs, for as long as there are any and nothing is drawn. */
  private sweepTimer: ReturnType<typeof setTimeout> | null = null;
  private viewport = { w: 1280, h: 720, dpr: 1, half: { w: 640, h: 360 } };
  private fpsWindow: number[] = [];
  /** Extra down-scale applied by `auto` quality while the display cannot keep up with playback. */
  private adaptive = 1;
  private tickTimes: number[] = [];
  /** How many pictures a second the display can show: 0 as long as that is not known. */
  private refresh = 0;
  /**
   * For how many milliseconds that is still to be measured. Only while nothing plays and the tab is on
   * show does it say anything, so whoever plays at once has only put it off.
   */
  private toMeasure = MEASURE_MS;
  /** When the display showed the last frame, and the shortest times there were between two of them. */
  private shownAt = 0;
  private readonly shortest: number[] = [];
  private adaptSince = 0;
  private warmTimer: ReturnType<typeof setTimeout> | null = null;
  /** The clips the shaders were last compiled for: those of every sequence, one record each. */
  private warmedFor: readonly Project['clips'][] | null = null;
  /** Somebody is choosing a look: what any of them is drawn with is to be ready. */
  private choosing = false;
  /** Tick rate before the step being evaluated; 0 = no step pending. */
  private adaptTrial = 0;
  /** After a step that did not help, do not probe again until this time. */
  private adaptBlockedUntil = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement | OffscreenCanvas,
    project: Project,
    resolver: MediaResolver,
    /**
     * Where the preview keeps what it finds to be missing of the picture of each file, as it is drawn
     * or is about to be. It is known until the asset has another file, or its file is asked for anew;
     * whoever hands it in still has it when this player is gone and the next one takes over.
     */
    readonly pictureLosses = new PictureLosses(),
    private readonly options: PlayerOptions = {},
  ) {
    this.project = project;
    this.library = new MediaLibrary(resolver);
    this.library.onGone = (assetId) => this.refreshAsset(assetId);
    this.stage = this.buildStage();
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    this.applySize();
    this.wake();
    this.scheduleWarm();
    fetchMaster();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisibility);
  }

  // ────────────────────────────────────────────────────── graphics context ──

  /** Replaced when the graphics context is restored after a loss: do not hold on to it. */
  get compositor(): Compositor {
    return this.stage.compositor;
  }

  /** Replaced together with `compositor`. */
  get sources(): SourceManager {
    return this.stage.sources;
  }

  /**
   * True from the moment the browser takes the graphics context away (GPU reset, too many contexts,
   * memory pressure) until it has been restored and rebuilt. Nothing is drawn meanwhile; `subscribe`
   * listeners are told when it changes.
   */
  get contextLost(): boolean {
    return this.lost;
  }

  private buildStage(): { compositor: Compositor; sources: SourceManager } {
    const compositor = new Compositor(this.canvas);
    const sources = new SourceManager(compositor.glx, this.library, this.pictureLosses);
    sources.onInvalidate = () => {
      this.dirty = true;
    };
    return { compositor, sources };
  }

  private readonly onContextLost = (e: Event): void => {
    // Without this the browser never offers the context back.
    e.preventDefault();
    if (this.lost) return;
    this.lost = true;
    // Programs, render targets and source textures went with the context. Stop the decoders that
    // feed those textures now; they start again on the context that replaces this one.
    this.stage.compositor.glx.markLost();
    this.stage.sources.dispose();
    this.notify();
  };

  private readonly onContextRestored = (): void => {
    if (!this.lost || this.disposed) return;
    let stage: { compositor: Compositor; sources: SourceManager };
    try {
      stage = this.buildStage();
    } catch (err) {
      // Lost again before it could be rebuilt; the next restore gets another go.
      console.warn('[player] could not rebuild the graphics context', err);
      return;
    }
    this.stage = stage;
    this.syncTransport();
    this.lost = false;
    this.applySize();
    this.dirty = true;
    this.warmedFor = null;
    this.scheduleWarm();
    this.notify();
  };

  // ─────────────────────────────────────────────────────────────── state ──

  getState = (): PlayerState => this.state;
  getFrame = (): number => this.frame;
  getProject = (): Project => this.project;

  subscribe = (fn: Listener): (() => void) => {
    this.stateListeners.add(fn);
    return () => this.stateListeners.delete(fn);
  };

  /** High-frequency playhead updates. Keep handlers cheap (they run inside the render loop). */
  onFrame = (fn: (frame: number) => void): (() => void) => {
    this.frameListeners.add(fn);
    return () => this.frameListeners.delete(fn);
  };

  /**
   * Told each time the picture of the timeline has been drawn, from inside the render loop: for
   * whoever derives something from it (scopes) and has nothing to do while it rests.
   */
  onDraw = (fn: Listener): (() => void) => {
    this.drawListeners.add(fn);
    return () => this.drawListeners.delete(fn);
  };

  private setState(patch: Partial<PlayerState>): void {
    this.state = { ...this.state, ...patch };
    this.notify();
  }

  private notify(): void {
    for (const fn of Array.from(this.stateListeners)) fn();
  }

  /**
   * Tell the decoders how the playhead is moving: backwards while shuttling in reverse, and strictly
   * frame after frame while playing. Paused, it may go either way, so they keep a little behind it.
   */
  private syncTransport(): void {
    const { playing, rate } = this.state;
    this.sources.direction = playing && rate < 0 ? -1 : 1;
    this.sources.sequential = playing;
  }

  private emitFrame(): void {
    for (const fn of Array.from(this.frameListeners)) fn(this.frame);
  }

  // ───────────────────────────────────────────────────────────── project ──

  setProject(project: Project): void {
    if (project === this.project) return;
    const prev = this.project;
    this.project = project;
    this.dirty = true;
    // Another timeline has other frames.
    if (prev.seq !== project.seq) this.dropPassage();
    if (prev.settings.width !== project.settings.width || prev.settings.height !== project.settings.height)
      this.applySize();
    const { playing, scrubbing } = this.state;
    if (playing && this.isLive()) {
      if (this.graph?.update(project)) this.restartAudio();
    } else this.graph?.syncMaster(project, !playing && !scrubbing);
    this.pieces?.setProject(project);
    this.followEnd();
    if (!this.state.playing) {
      const kept = keptPlayhead(prev, project, this.frame);
      if (kept !== this.frame) this.seek(kept);
    }
    this.scheduleWarm();
  }

  /**
   * The clips of every sequence of `project`, one record for each. A record is a new object when
   * a clip in its sequence has changed and the same one for as long as none has, so two such
   * lists with the same records hold the same clips.
   */
  private static clipRecords(project: Project): Project['clips'][] {
    const records: Project['clips'][] = [];
    const all = everySequence(project);
    for (const id in all) records.push(all[id].clips);
    return records;
  }

  /** Whether the shaders have been compiled for the clips the project has now. */
  private isWarm(): boolean {
    const was = this.warmedFor;
    if (!was) return false;
    const now = Player.clipRecords(this.project);
    return now.length === was.length && now.every((record, i) => record === was[i]);
  }

  /**
   * Compile the shaders this project uses ahead of time, one per idle slice, so that the first frame
   * with a given effect or transition does not stall playback while its program links. The clips
   * inside compound clips count like those on the timeline being shown: they are drawn with it.
   */
  private scheduleWarm(): void {
    if (this.warmTimer || this.disposed || this.isWarm()) return;
    this.warmTimer = setTimeout(() => {
      this.warmTimer = null;
      if (this.disposed) return;
      const project = this.project;
      const effects = new Set<EffectDef>();
      const transitions = new Set<TransitionDef>();
      const use = (type: string): void => {
        const def = getEffectDef(type);
        if (def) effects.add(def);
      };
      for (const clip of everyClip(project)) {
        for (const inst of clip.effects) {
          // A look brings effects of its own.
          if (isLook(inst)) for (const { type } of getLook(inst.params.look)?.effects ?? []) use(type);
          else use(inst.type);
        }
        for (const t of [clip.transIn, clip.transOut]) {
          const def = t ? getTransitionDef(t.type) : undefined;
          if (def) transitions.add(def);
        }
      }
      if (this.choosing) for (const look of LOOKS) for (const { type } of look.effects) use(type);
      if (warmNext(this.compositor.glx, effects, transitions)) this.scheduleWarm();
      else this.warmedFor = Player.clipRecords(project);
    }, 40);
  }

  /**
   * The media behind an asset changed location or became available (finished uploading on a peer,
   * finished downloading). Everything that was concluded from the old answer is dropped, picture and
   * sound, so the next frame asks afresh.
   */
  refreshAsset(assetId: string): void {
    this.sources.resetAsset(assetId);
    this.graph?.forget(assetId);
    this.pieces?.forget();
    this.finder?.forget(assetId);
    if (this.state.playing) this.restartAudio();
  }

  // ───────────────────────────────────────────────────────────── viewport ──

  /**
   * Tell the player how large the picture is on screen so `auto` quality can match it. `half` is how
   * large each of two would be, side by side: it is known beforehand, so that the canvas need not be
   * made another size, and be blank for a moment, once they are there.
   */
  setViewport(
    cssWidth: number,
    cssHeight: number,
    dpr: number,
    half: { w: number; h: number } = { w: cssWidth / 2, h: cssHeight / 2 },
  ): void {
    this.viewport = {
      w: Math.max(1, cssWidth),
      h: Math.max(1, cssHeight),
      dpr: Math.max(1, dpr),
      half: { w: Math.max(1, half.w), h: Math.max(1, half.h) },
    };
    this.applySize();
  }

  setQuality(quality: PreviewQuality): void {
    this.setState({ quality });
    this.applySize();
  }

  private applySize(): void {
    const { width, height } = this.project.settings;
    const max = this.compositor.glx.caps.maxTextureSize;
    const even = (v: number): number => Math.max(2, Math.round(v / 2) * 2);
    // Two pictures share the canvas, and each of them is drawn as a whole one is.
    const { paired } = this.state;
    const shown = paired ? this.viewport.half : this.viewport;
    let scale: number;
    if (this.state.quality === 'auto') {
      const fit = Math.min((shown.w * this.viewport.dpr) / width, (shown.h * this.viewport.dpr) / height);
      // Never render more pixels than the project has; quantise so small layout jitters do not
      // reallocate every buffer.
      scale = Math.max(0.1, Math.min(1, Math.ceil(fit * 8) / 8));
    } else scale = this.state.quality;
    scale = Math.min(scale, max / (paired ? 2 * width : width), max / height);
    // The canvas keeps its size while playback adapts; only the buffers behind it shrink.
    const cw = even(width * scale) * (paired ? 2 : 1);
    const ch = even(height * scale);
    const render = this.state.quality === 'auto' ? Math.max(0.1, scale * this.adaptive) : scale;
    const w = even(width * render);
    const h = even(height * render);
    if (
      w !== this.compositor.width ||
      h !== this.compositor.height ||
      cw !== this.compositor.canvas.width ||
      ch !== this.compositor.canvas.height
    ) {
      this.compositor.setSize(w, h, cw, ch);
      this.dirty = true;
    }
    this.stats.renderWidth = w;
    this.stats.renderHeight = h;
  }

  /**
   * Let go of every file but `keep`: what was looked at before, and is held open for nothing. One
   * that is asked for again is opened again.
   */
  releaseFiles(keep: ID | null = null): void {
    for (const id of this.library.held()) {
      if (id === keep) continue;
      this.graph?.forget(id);
      this.sources.release(id);
    }
  }

  // ──────────────────────────────────────────────────────────── transport ──

  /** The sound is the clock once it runs, and once it is known whether there is a limiter (`AudioGraph.ready`). */
  private clockKind(): 'audio' | 'perf' {
    const runs = this.audioCtx?.state === 'running' && !this.soundRests;
    return runs && this.graph?.isReady ? 'audio' : 'perf';
  }

  /**
   * Have the audio device awake, for something that must not wait for it. Comes back when it is, or
   * after 0.3 s, whichever is first. It stays awake until `restSound` is called, by whoever called
   * this or by what plays next when that is over.
   */
  async wakeSound(): Promise<void> {
    if (this.disposed) return;
    if (this.restTimer) clearTimeout(this.restTimer);
    this.restTimer = null;
    this.ensureAudio();
    const { audioCtx, graph } = this;
    if (!audioCtx || !graph) return;
    const awake = Promise.all([audioCtx.resume(), graph.ready]).then(
      () => this.soundWakes(),
      // The browser does not allow any, or there is no device. The clock of the page does without.
      () => {},
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enough = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, WAIT_FOR_SOUND_MS);
    });
    await Promise.race([awake, enough]);
    clearTimeout(timer);
  }

  private soundWakes(): void {
    this.soundRests = false;
    this.deaf = false;
    // Now, and not with the next frame of the display: a tab that is not on show gets none.
    this.syncFrameToClock();
  }

  /**
   * The sound is over: when nothing has been heard for a while, let the audio device go. A device
   * that is kept costs power, and the browser marks the tab as one that makes sound. What plays, or
   * is dragged and heard, is not over yet, and calls this itself when it is.
   */
  restSound(): void {
    if (this.state.playing || this.chased) return;
    if (this.pumpTimer) clearInterval(this.pumpTimer);
    this.pumpTimer = null;
    if (this.restTimer) clearTimeout(this.restTimer);
    this.restTimer = null;
    if (!this.audioCtx || this.disposed) return;
    this.restTimer = setTimeout(() => {
      this.restTimer = null;
      const { audioCtx } = this;
      if (!audioCtx) return;
      // A step that took long to draw may only be heard now.
      if (audioCtx.currentTime < this.soundUntil() + 0.05) return this.restSound();
      this.soundRests = true;
      void audioCtx.suspend().catch(() => {});
    }, SOUND_RESTS_MS);
  }

  /**
   * Read a clock in seconds. The audio clock is offset by output latency so that the frame on
   * screen matches the sound leaving the speakers, not the sound entering the audio pipeline. What
   * the limiter holds back is part of that.
   */
  private readClock(kind: 'audio' | 'perf'): number {
    if (kind === 'audio' && this.audioCtx) {
      const latency =
        (this.audioCtx.outputLatency || 0) + (this.audioCtx.baseLatency || 0) + (this.graph?.latency ?? 0);
      return this.audioCtx.currentTime - Math.min(latency, 0.25);
    }
    return performance.now() / 1000;
  }

  private fps(): number {
    return this.project.settings.fpsNum / this.project.settings.fpsDen;
  }

  /**
   * The frames playing goes from and to. The marks are for editing and for the export, so it passes
   * them; only with Loop on does it go round between them, as far as there is something to play.
   */
  private bounds(): { start: number; end: number } {
    const end = sequenceEnd(this.project);
    if (this.passage) return { start: this.passage.start, end: Math.min(this.passage.end, end) };
    const marked = this.state.loop ? closedRange(this.project, this.state.range) : null;
    if (marked) return { start: marked.in, end: marked.out };
    // Inside a compound clip that is where its contents begin, not the empty time before them.
    return { start: timelineStart(this.project), end };
  }

  /** The frame at which playing ends, or goes round, in the direction it goes in. */
  private goesTo(): number {
    const { start, end } = this.bounds();
    return this.state.rate < 0 ? start : end;
  }

  /**
   * What is heard is scheduled ahead, as far as playing went when it began. When that is moved
   * meanwhile, by the marks, by Loop or by a clip at the end, the sound has to know: it would fall
   * silent at the old end otherwise, and the picture would go on. It begins anew from where the
   * playhead is only if something that plays hangs on that end.
   */
  private followEnd(): void {
    const to = this.goesTo();
    if (!this.state.playing || to === this.soundGoesTo) return;
    if (this.graph?.endAt(this.seconds(to)) === false) this.soundGoesTo = to;
    else this.restartAudio();
  }

  /** Where the playhead rests at the end of what is played, which is at `end`. */
  private restAt(end: number): number {
    return this.options.stays ? Math.max(0, end - 1) : end;
  }

  /** Play on as usual from here, wherever the playhead is by now. */
  private dropPassage(): void {
    if (!this.passage) return;
    this.passage = null;
    this.setState({ within: null });
  }

  /** Play the marked range from its beginning and stop on its last frame. False: nothing is marked. */
  playRange(): boolean {
    const marked = closedRange(this.project, this.state.range);
    if (!marked || this.disposed) return false;
    this.playWithin('range', { start: marked.in, end: marked.out, rest: marked.out - 1, back: false });
    return true;
  }

  /**
   * Play from `seconds` before the playhead to as long after it, and put the playhead back where it
   * was: what a cut is judged by. Asked again meanwhile, it begins again around the same place.
   */
  playAround(seconds = 2): void {
    if (this.disposed) return;
    const first = this.passage?.back ? this.passage.rest : Math.floor(this.frame);
    const n = Math.max(1, Math.round(seconds * this.fps()));
    const start = Math.max(timelineStart(this.project), first - n);
    const end = Math.min(sequenceEnd(this.project), first + n + 1);
    if (end > start) this.playWithin('around', { start, end, rest: first, back: true });
  }

  /**
   * Play from one frame to a later one and stop on that, also while Loop is on: what a move looks like
   * that was made just now, for whoever made it.
   */
  playWay(from: number, to: number): void {
    const start = Math.max(timelineStart(this.project), Math.floor(from));
    const rest = Math.min(sequenceEnd(this.project) - 1, Math.floor(to));
    if (this.disposed || rest <= start) return;
    this.playWithin('way', { start, end: rest + 1, rest, back: false, once: true });
  }

  private playWithin(
    within: NonNullable<PlayerState['within']>,
    passage: NonNullable<Player['passage']>,
  ): void {
    this.endDrag();
    this.passage = passage;
    this.frame = passage.start;
    this.begin(1, within);
    this.emitFrame();
  }

  /**
   * With `atOnce` the picture does not wait for an audio device that sleeps, and the sound joins it
   * when that is there: for whoever speaks to the picture while they are being recorded.
   */
  play(rate = 1, { atOnce = false } = {}): void {
    if (this.disposed) return;
    this.endDrag();
    this.dropPassage();
    this.begin(rate, null, atOnce);
  }

  private begin(rate: number, within: PlayerState['within'] = null, atOnce = false): void {
    const { start, end } = this.bounds();
    if (rate > 0 && this.frame >= this.restAt(end)) this.frame = start;
    // From past the end backwards too, there is nothing to play before the end.
    if (rate < 0 && (this.frame <= start || this.frame > end)) this.frame = this.restAt(end);
    void this.wakeSound();
    this.setState({ playing: true, rate, within });
    this.wake();
    this.syncTransport();
    this.adaptSince = performance.now();
    this.lastDrawn = -1;
    this.warmedAt = -1;
    this.reanchor();
    // Sound and picture begin together, on the frame that is seen. For a device that sleeps the
    // playhead waits a moment therefore, but not where nothing would be heard of it.
    const waits = !atOnce && this.anchorKind === 'perf' && this.audioCtx && this.isHeard() && !this.deaf;
    this.waitingSince = waits ? performance.now() : null;
    this.restartAudio();
  }

  pause(): void {
    // Stopped while the playhead is dragged, it does not play on when that is let go of.
    this.resumes = false;
    if (!this.state.playing) return;
    this.syncFrameToClock();
    // Slowed down, a frame is looked at before it is stopped on: that one, not the one that is due.
    if (Math.abs(this.state.rate) < 1 && this.lastDrawn >= 0) this.frame = this.lastDrawn;
    this.silence();
    // Whoever has looked at a cut is back at it, however the look at it ended.
    const last = this.options.stays ? this.restAt(sequenceEnd(this.project)) : Infinity;
    const { back = false, rest = last } = this.passage ?? {};
    this.frame = back ? rest : Math.min(Math.round(this.frame), rest);
    this.passage = null;
    this.setState({ playing: false, rate: 1, within: null });
    this.restSound();
    this.syncTransport();
    this.dirty = true;
    this.emitFrame();
  }

  toggle(): void {
    if (this.state.playing) this.pause();
    else this.play(1);
  }

  /** J / K / L style shuttle. */
  shuttle(dir: -1 | 0 | 1): void {
    if (dir === 0) return this.pause();
    this.endDrag();
    this.dropPassage();
    const cur = this.state.playing ? this.state.rate : 0;
    let next: number;
    if (dir > 0) next = cur <= 0 ? 1 : Math.min(8, cur * 2);
    else next = cur >= 0 ? -1 : Math.max(-8, cur * 2);
    if (this.state.playing) {
      this.syncFrameToClock();
      this.setState({ rate: next });
      this.syncTransport();
      this.reanchor();
      this.restartAudio();
    } else this.play(next);
  }

  /**
   * One frame on in a direction, and after a moment on from there at a quarter of the speed, until
   * it is called with 0: for a key that is held. A short press is one frame exactly.
   */
  creep(dir: -1 | 0 | 1): void {
    if (this.creepTimer) clearTimeout(this.creepTimer);
    this.creepTimer = null;
    if (dir === 0) {
      if (this.state.playing && Math.abs(this.state.rate) === CREEP) this.pause();
      return;
    }
    if (this.disposed) return;
    this.step(dir);
    this.creepTimer = setTimeout(() => {
      this.creepTimer = null;
      const { start, end } = this.bounds();
      // Not round to the other end, as playing from an end would.
      if (dir > 0 ? this.frame + 1 < end : this.frame > start) this.play(dir * CREEP);
    }, CREEP_AFTER_MS);
  }

  /**
   * The playhead is being dragged and is on `frame`: the picture follows, and pieces of the sound
   * from there. What was playing waits. With null it is let go of, and what was playing goes on.
   * One that is only `pressed` as yet is not heard: whoever clicks goes somewhere to look.
   */
  scrub(frame: number | null, { pressed = false } = {}): void {
    if (this.disposed) return;
    if (frame === null) {
      const { resumes } = this;
      this.endDrag();
      this.outplayed = false;
      if (resumes) this.play(1);
      return;
    }
    const begins = !this.state.scrubbing && !this.outplayed;
    if (begins) {
      const { playing } = this.state;
      this.pause();
      this.resumes = playing;
      this.setState({ scrubbing: true });
    }
    this.seek(frame);
    if (pressed || this.chased || !this.state.scrubbing) return;
    this.chased = true;
    void this.wakeSound();
    this.pieces?.chase(() => (this.hearsSteps() ? this.seconds(this.frame) : null), false);
  }

  /** The drag of the playhead is over, as far as it is heard, and nothing begins to creep. */
  private endDrag(): void {
    if (this.creepTimer) clearTimeout(this.creepTimer);
    this.creepTimer = null;
    if (!this.state.scrubbing) return;
    this.pieces?.stop();
    this.resumes = false;
    this.outplayed = true;
    if (this.chased) {
      this.chased = false;
      this.restSound();
    }
    this.setState({ scrubbing: false });
  }

  /**
   * Put the playhead on `frame`. At rest it can stand some minutes past the end of the timeline,
   * where something is to be put; while playing it stays within, since playing stops at the end.
   * With `heard` the frame arrived at is heard as well: for whoever goes there step by step. At
   * either end a key goes nowhere, and held there it would sound the same frame on and on.
   */
  seek(frame: number, { heard = false } = {}): void {
    const end = this.restAt(sequenceEnd(this.project));
    const last = this.state.playing || this.options.stays ? end : playheadLimit(this.project);
    const f = Math.max(0, Math.min(Math.round(frame), last));
    const goes = f !== this.frame;
    this.dropPassage();
    this.frame = f;
    this.dirty = true;
    // A jump is not a run of dropped frames.
    this.lastDrawn = -1;
    this.warmedAt = -1;
    if (this.state.playing) {
      this.reanchor();
      this.restartAudio();
    } else if (heard && goes && !this.state.scrubbing) this.hearFrame();
    this.emitFrame();
  }

  step(delta: number): void {
    if (this.state.playing) this.pause();
    this.seek(this.frame + delta, { heard: true });
  }

  /** One frame of sound, that of the picture on view. */
  private hearFrame(): void {
    if (!this.hearsSteps()) return;
    void this.wakeSound();
    const { graph, pieces } = this;
    if (!graph || !pieces) return;
    this.restSound();
    const at = pictureFrame(this.project, this.frame);
    const hear = (): void => pieces.once(this.seconds(at), this.seconds(1));
    if (graph.isReady) hear();
    // The first time, it is not known yet what lies behind the mix. Until then it is mute.
    else
      void graph.ready.then(() => {
        if (!this.disposed && !this.state.playing && pictureFrame(this.project, this.frame) === at) hear();
      });
  }

  /** Whether anything is heard of a playhead that is stepped or dragged. */
  private hearsSteps(): boolean {
    return this.state.stepSound && this.isHeard();
  }

  /** Whether somebody listens at all: for nobody, nothing is drawn. */
  private isHeard(): boolean {
    return !this.state.muted && this.state.volume > 0;
  }

  private seconds(frames: number): number {
    return framesToSeconds(frames, this.project.settings);
  }

  /** Whether steps and drags of the playhead are heard. Playing is, in whatever direction. */
  setStepSound(stepSound: boolean): void {
    if (stepSound !== this.state.stepSound) this.setState({ stepSound });
  }

  /**
   * When the last piece of sound ends that has been handed over, on the clock of the audio context,
   * or 0. Whoever puts the context to sleep waits for it.
   */
  soundUntil(): number {
    return this.pieces?.until ?? 0;
  }

  setLoop(loop: boolean): void {
    this.setState({ loop });
    this.followEnd();
  }

  /** Mark a range, or with null nothing. One without either end is none. */
  setRange(range: MarkedRange | null): void {
    this.setState({ range: range && (range.in !== null || range.out !== null) ? range : null });
    this.followEnd();
  }

  setMuted(muted: boolean): void {
    this.listenWith({ muted });
  }

  setVolume(volume: number): void {
    this.listenWith({ volume: Math.max(0, Math.min(1.5, volume)) });
  }

  private listenWith(patch: Pick<PlayerState, 'muted'> | Pick<PlayerState, 'volume'>): void {
    const before = this.isHeard();
    this.setState(patch);
    this.applyVolume();
    // Backwards there is a mix to be drawn, or none any more.
    if (this.isHeard() !== before && !this.isLive()) this.restartAudio();
  }

  setFalseColor(on: boolean): void {
    this.setState({ falseColor: on });
    this.dirty = true;
  }

  /** How loud somebody listens. It lies behind the meters, and no export hears of it. */
  private applyVolume(): void {
    if (!this.graph || !this.audioCtx) return;
    const gain = this.graph.monitor?.gain;
    if (!gain) return;
    const { audioCtx, soundRests } = this;
    const to = this.state.muted ? 0 : this.state.volume;
    if (soundRests || audioCtx.state !== 'running') {
      // No time goes by for a fade while the device sleeps: it would be heard with the next sound.
      gain.cancelScheduledValues(0);
      gain.setValueAtTime(to, audioCtx.currentTime);
    } else gain.setTargetAtTime(to, audioCtx.currentTime, 0.01);
  }

  private reanchor(): void {
    this.anchorKind = this.clockKind();
    this.anchorFrame = this.frame;
    this.anchorTime = this.readClock(this.anchorKind);
  }

  private syncFrameToClock(): void {
    if (!this.state.playing) return;
    if (this.waitingSince !== null) {
      if (this.clockKind() === 'perf') {
        if (performance.now() - this.waitingSince < WAIT_FOR_SOUND_MS) return;
        this.deaf = true;
      }
      this.waitingSince = null;
      this.reanchor();
      this.restartAudio();
      return;
    }
    const { rate } = this.state;
    const elapsed = this.readClock(this.anchorKind) - this.anchorTime;
    const frame = this.anchorFrame + elapsed * this.fps() * rate;
    // The clock can step back a little: how late the output is only becomes known once sound
    // flows, a moment after playback has begun. The playhead waits for it there. Following it
    // back would show an earlier frame, which a decoder running forward has to seek for.
    this.frame = rate > 0 ? Math.max(this.frame, frame) : Math.min(this.frame, frame);
    if (this.clockKind() !== this.anchorKind) {
      // The AudioContext started (or stalled): hand the playhead over to the other clock.
      this.reanchor();
      this.restartAudio();
    }
  }

  // ──────────────────────────────────────────────────────────────── audio ──

  private ensureAudio(): void {
    if (this.audioCtx || typeof AudioContext === 'undefined') return;
    try {
      this.audioCtx = new AudioContext({
        latencyHint: 'interactive',
        sampleRate: this.project.settings.sampleRate,
      });
    } catch {
      try {
        this.audioCtx = new AudioContext({ latencyHint: 'interactive' });
      } catch {
        this.audioCtx = null;
        return;
      }
    }
    this.graph = new AudioGraph(this.audioCtx, this.library, true);
    this.graph.onProblem = (problem) => {
      if (problem.reason === 'decode-error') this.library.doubt(problem.assetId);
      this.onAudioProblem?.(problem);
    };
    this.graph.onReading = (reading) => this.log.push(reading);
    // The first that is heard can be a step, which no play has come before.
    this.graph.syncMaster(this.project, true);
    void this.graph.ready.then(() => this.applyVolume());
    this.pieces = new SoundPieces(this.audioCtx, this.library, this.graph.master);
    this.pieces.hearing = this.speech;
    this.pieces.setProject(this.project);
  }

  /** No sound from here on, and none of what still comes out is measured. */
  private silence(): void {
    this.graph?.stop();
    this.pieces?.stop();
    this.measure(false);
  }

  /** Whether what is heard from here on counts for how loud it was. */
  private measure(on: boolean): void {
    this.graph?.count(on);
    this.log.measuring = on;
  }

  /**
   * Who listens to the files for where somebody speaks, for the tracks that go down for it, and to
   * the noise in them for Clear voice. Whoever
   * shows that as well gives the player the one it asks itself, so that each file is listened to
   * once. Without one the player has one of its own.
   */
  get speech(): SpeechFinder {
    if (!this.finder) this.speech = this.ownFinder ??= new SpeechFinder(this.library);
    return this.finder!;
  }

  set speech(finder: SpeechFinder) {
    if (finder === this.finder) return;
    this.unlisten?.();
    this.finder = finder;
    this.unlisten = finder.subscribe(() => {
      if (this.state.playing && this.graph?.listened()) this.restartAudio();
      this.pieces?.listened();
    });
    if (this.graph) {
      this.graph.hearing = finder;
      if (this.state.playing && this.graph.listened()) this.restartAudio();
    }
    if (this.pieces) {
      this.pieces.hearing = finder;
      this.pieces.listened();
    }
    if (finder !== this.ownFinder) {
      this.ownFinder?.dispose();
      this.ownFinder = null;
    }
  }

  /**
   * How loud what has been played is: now, over the last seconds, and all of it since `resetLoudness`.
   * Only what plays forwards at normal speed counts. Cheap enough to be asked for every frame.
   */
  loudness(): LoudnessNow {
    return this.log.now();
  }

  /** Forget how loud what was played until now has been. */
  resetLoudness(): void {
    this.log.reset();
  }

  /**
   * Whether what is heard here goes through the limiter, as an export always does. Null while that is
   * not known: it is asked for when something is played for the first time.
   */
  get limits(): boolean | null {
    return this.graph?.isReady ? this.graph.limits : null;
  }

  /** Whether the mixer can play it: forwards, and neither much slower nor much faster than it is. */
  private isLive(): boolean {
    return this.state.rate > 0.5 && this.state.rate <= 2;
  }

  /** Backwards, slowly or fast, in pieces of the mix, from where the clock was anchored. */
  private playPieces(): void {
    const { pieces, anchorTime } = this;
    const { rate } = this.state;
    if (!pieces) return;
    this.graph?.stop();
    this.measure(false);
    if (!this.isHeard()) return pieces.stop();
    const from = this.seconds(this.anchorFrame);
    const { start, end } = this.bounds();
    if (Math.abs(rate) <= 2) pieces.run(from, anchorTime, rate, this.seconds(rate < 0 ? start : end));
    // Faster than that, voices would be too high to follow: short pieces at their own pitch.
    else pieces.chase((time) => from + (time - anchorTime) * rate, rate < 0);
  }

  private restartAudio(): void {
    const { graph, audioCtx } = this;
    if (!graph || !audioCtx || !this.state.playing) return;
    const rate = this.state.rate;
    this.soundGoesTo = this.goesTo();
    if (this.anchorKind !== 'audio' || !this.isLive()) {
      // No sound until the audio clock is actually running.
      if (this.anchorKind === 'audio') this.playPieces();
      else this.silence();
      this.applyVolume();
      return;
    }
    const { end } = this.bounds();
    this.pieces?.stop();
    graph.hearing = this.speech;
    this.measure(rate === 1);
    // `anchorTime` is on the latency-compensated clock, so scheduling against it directly makes
    // sound emerge exactly when its frame is on screen.
    graph.start(this.project, {
      startSec: this.seconds(this.anchorFrame),
      t0: this.anchorTime,
      rate,
      endSec: this.seconds(end),
    });
    this.applyVolume();
    void graph.pump();
    if (!this.pumpTimer) {
      this.pumpTimer = setInterval(() => {
        if (this.state.playing) void this.graph?.pump();
      }, 200);
    }
  }

  /**
   * Peak meters: master [L, R] and one value per audio track id. What is heard backwards or of a
   * dragged playhead is the mix, and shows on the master alone.
   */
  levels(): { master: [number, number]; tracks: Record<string, number> } {
    const tracks: Record<string, number> = {};
    if (!this.graph || !(this.state.playing || this.state.scrubbing)) return { master: [0, 0], tracks };
    for (const t of tracksOf(this.project).audio) tracks[t.id] = this.graph.trackLevel(t.id);
    return { master: this.graph.masterLevels(), tracks };
  }

  // ───────────────────────────────────────────────────────────── rendering ──

  /** Request a redraw on the next animation frame. */
  invalidate(): void {
    this.dirty = true;
  }

  /**
   * How many times the picture has been drawn since the player was made. It only ever grows, so
   * whoever derives something from the picture (scopes) can tell that nothing was drawn since it
   * last looked without reading a pixel.
   */
  get drawnFrames(): number {
    return this.drawn;
  }

  private renderOptions(): RenderOptions {
    return { falseColor: this.state.falseColor, fast: this.state.playing, trial: this.trial };
  }

  /**
   * Show `clips` as if they had been given the look `look`, or as they are without one when it is
   * null. Only this preview shows it: nothing is written, nobody else sees it and no export holds it.
   * A clip that has a look already shows the other one as strong as its own is, as `withLook` would
   * have it. The clips are those of the timeline that is open.
   *
   * It lasts until `endTry`, which whoever began it has to call; another `tryLook` replaces it.
   */
  tryLook(clips: Iterable<ID>, look: string | null): void {
    this.trial = { clips: new Set(clips), look };
    this.dirty = true;
  }

  /** Show every clip with its own look again. */
  endTry(): void {
    if (!this.trial) return;
    this.trial = null;
    this.dirty = true;
  }

  /**
   * Show two pictures side by side in place of the timeline, until null shows it again. The playhead
   * stays where it is, and goes on when it is playing. The canvas is made twice as wide for it once
   * both pictures are there (`PlayerState.paired`), and until then the one that was there stays: a
   * drag would begin with a black half else. It is made narrow again where the timeline is drawn into
   * it, because a canvas that is given another size is blank. Whoever lays it out does so by `paired`.
   */
  showPair(pair: PicturePair | null): void {
    if (!pair && !this.pair) return;
    this.pair = pair;
    this.dirty = true;
  }

  /**
   * Draw the two pictures, each into its half of the canvas. The layers under the playhead are named
   * with theirs: what a frame does not name is let go of, and the timeline would have black places
   * in it afterwards.
   */
  private drawPair(pair: PicturePair, playhead: number): void {
    const descs = pair.map((one) => one && resolveFrame(one.project, one.frame));
    const under = resolveFrame(this.project, pictureFrame(this.project, playhead));
    const both = { ...under, layers: descs.flatMap((desc) => desc?.layers ?? []) };
    void this.sources.prepare(this.project, { ...both, layers: [...both.layers, ...under.layers] }, false);
    // More of a file arriving asks for a redraw by itself.
    if (this.state.paired || this.sources.settled(both)) {
      if (!this.state.paired) {
        this.setState({ paired: true });
        this.applySize();
        // What the new size asks to have drawn is drawn now.
        this.dirty = false;
      }
      for (const half of [0, 1] as const) {
        const desc = descs[half];
        if (desc)
          this.compositor.render(pair[half]!.project, desc, this.sources, { ...this.renderOptions(), half });
        else this.compositor.blank(half);
      }
    }
    this.sources.collect();
  }

  /**
   * The frame that was drawn last, 192 pixels wide and as the viewer shows it, but with the clips
   * `bare` without their look: what a look that is chosen for them would be put over. Nothing of it
   * is seen. Null while that cannot be said: nothing has been drawn yet, a picture in the frame is
   * still being fetched, there is nothing in the frame, or the graphics card is not to be had. It
   * may be had after the next frame that is drawn (`drawnFrames`).
   *
   * Whoever asks is about to show the looks to choose from. From then on the shaders of all of them
   * are made ready in idle moments, so that the first one that is tried on does not hold up the page.
   */
  async picture(bare: Iterable<ID>): Promise<ImageData | null> {
    if (!this.onView || this.disposed) return null;
    if (!this.choosing) {
      this.choosing = true;
      this.warmedFor = null;
      this.scheduleWarm();
    }
    const { project, desc } = this.onView;
    const trial: LookTrial = { clips: new Set(bare), look: null };
    return this.compositor.picture(
      project,
      desc,
      this.sources,
      { ...this.renderOptions(), trial },
      PICTURE_WIDTH,
    );
  }

  /** The picture has to be drawn again. Setting it asks for the frame of the display that does so. */
  private get dirty(): boolean {
    return this.due;
  }

  private set dirty(on: boolean) {
    this.due = on;
    if (on) this.wake();
  }

  /**
   * Have the next frame of the display, unless it is asked for already. Nothing asks for one while
   * the picture rests: a page that is only open would keep the machine awake otherwise.
   */
  private wake(): void {
    if (!this.raf && !this.disposed) this.raf = requestAnimationFrame(this.tick);
  }

  private readonly tick = (shownAt: number): void => {
    this.raf = 0;
    if (this.disposed) return;
    const now = performance.now();
    const measured = !this.state.playing && this.toMeasure > 0;
    if (this.state.playing || measured) this.wake();
    if (measured) this.timeDisplay(shownAt);
    this.shownAt = shownAt;
    this.advance(now);
    if (!this.raf) this.sweepLater();
  };

  /**
   * Nothing is drawn from here on, so nothing lets go of the decoders the last moves left behind. A
   * timer does, once a second for as long as there are any.
   */
  private sweepLater(): void {
    if (this.sweepTimer || this.disposed || !this.sources.idle) return;
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null;
      this.sources.releaseIdle();
      this.sweepLater();
    }, IDLE_SWEEP_MS);
  }

  /** Take the playhead to where the clock says it is, and draw the frame there if it is another one. */
  private advance(tickedAt: number): void {
    this.adapt(tickedAt);

    if (this.state.playing) {
      this.syncFrameToClock();
      const { start, end } = this.bounds();
      const forward = this.state.rate > 0;
      // As the picture counts below: a hair before the end is the frame after the last one already.
      if (forward ? this.frame + 1e-6 >= end : this.frame <= start) {
        if (this.state.loop && end > start && !this.passage?.once) {
          this.frame = forward ? start : end - 1;
          this.lastDrawn = -1;
          this.reanchor();
          this.restartAudio();
        } else {
          this.frame = this.passage?.rest ?? (forward ? this.restAt(end) : start);
          this.passage = null;
          this.silence();
          this.setState({ playing: false, rate: 1, within: null });
          this.restSound();
          this.syncTransport();
          this.dirty = true;
        }
      }
    }

    const display = Math.max(0, Math.floor(this.frame + 1e-6));
    if (display === this.lastDrawn && !this.dirty) return;
    const advanced = display !== this.lastDrawn;
    if (this.state.playing && advanced && this.lastDrawn >= 0) {
      const skipped = Math.abs(display - this.lastDrawn) - 1;
      if (skipped > 0 && Math.abs(this.state.rate) <= 1) this.stats.dropped += skipped;
    }
    this.lastDrawn = display;
    if (!this.pair && this.state.paired) {
      this.setState({ paired: false });
      this.applySize();
    }
    if (this.compositor.glx.contextLost) {
      // Nothing to draw on. The playhead and the sound carry on, and the picture catches up when
      // the context is back.
      if (advanced) this.emitFrame();
      return;
    }
    if (this.pair) {
      // However far it plays meanwhile, the two pictures stay what they are.
      if (this.dirty) {
        this.dirty = false;
        this.drawPair(this.pair, display);
      }
      if (advanced) this.emitFrame();
      return;
    }
    this.dirty = false;

    const t0 = performance.now();
    const desc = resolveFrame(this.project, pictureFrame(this.project, display));
    void this.sources.prepare(this.project, desc, false);
    const st = this.compositor.render(this.project, desc, this.sources, this.renderOptions());
    this.onView = { project: this.project, desc };
    this.drawn++;
    for (const fn of Array.from(this.drawListeners)) fn();
    this.sources.collect();
    const now = performance.now();
    this.stats.renderMs = this.stats.renderMs * 0.9 + (now - t0) * 0.1;
    this.stats.passes = st.passes;
    if (this.state.playing) {
      this.fpsWindow.push(now);
      while (this.fpsWindow.length && now - this.fpsWindow[0] > 1000) this.fpsWindow.shift();
      this.stats.fps = this.fpsWindow.length;
      // Clips are warmed up a second ahead; looking for them a few times in that second is enough.
      if (this.warmedAt < 0 || Math.abs(display - this.warmedAt) >= this.fps() / 4) {
        this.warmedAt = display;
        this.prewarm(display);
      }
    }
    if (advanced) this.emitFrame();
  }

  /**
   * How often the display shows a picture, told by the shortest times between two of them and not by
   * how many come in a second: while a large project is being opened many are missed, but not every one.
   */
  private timeDisplay(shownAt: number): void {
    const step = shownAt - this.shownAt;
    // The first picture is drawn first.
    if (this.drawn > 0) this.toMeasure -= Math.min(step, NOT_ON_SHOW);
    // Two frames in one go, and a tab that was not on show.
    if (step < 2 || step > NOT_ON_SHOW) return;
    const { shortest } = this;
    shortest.push(step);
    shortest.sort((a, b) => a - b);
    shortest.length = Math.min(TOO_SHORT + 1, shortest.length);
    if (shortest.length > TOO_SHORT) this.refresh = 1000 / shortest[TOO_SHORT];
  }

  /**
   * Dynamic playback resolution. Animation frames arrive only as fast as the GPU can present them,
   * so a tick rate well under the timeline's frame rate means the preview is too heavy for this
   * machine: halve it (down to a quarter) until playback stops, then draw the paused frame at the
   * full preview size again. If a step down does not buy a clearly better rate, resolution was not
   * the bottleneck, so the step is undone and not retried for a minute. Only `auto` quality adapts;
   * an explicit choice is respected.
   */
  private resetAdaptWindow(now: number): void {
    this.tickTimes.length = 0;
    this.adaptSince = now;
  }

  /** Animation frames stop in a hidden tab; coming back must not look like a slow machine. */
  private readonly onVisibility = (): void => {
    this.resetAdaptWindow(performance.now());
  };

  private adapt(now: number): void {
    const times = this.tickTimes;
    // A gap of seconds is not slow rendering (the machine slept, a debugger paused us): start
    // measuring afresh. Background tabs are handled by `onVisibility`.
    if (times.length && now - times[times.length - 1] > 2000) this.resetAdaptWindow(now);
    times.push(now);
    while (now - times[0] > 1000) times.shift();
    // A display that shows more than was measured: the window may have been moved to another one.
    this.refresh = Math.max(this.refresh, times.length);
    if (!this.state.playing) {
      this.adaptTrial = 0;
      if (this.adaptive !== 1) {
        this.adaptive = 1;
        this.applySize();
      }
      return;
    }
    if (this.state.quality !== 'auto' || now < this.adaptBlockedUntil || this.refresh < 10) return;
    // Judge only on a full second measured at the current size.
    if (now - this.adaptSince < 1300) return;
    const rate = times.length;
    const fps = this.project.settings.fpsNum / this.project.settings.fpsDen;
    const enough = rate >= Math.min(fps, this.refresh) * 0.7;
    if (this.adaptTrial > 0 && !enough && rate < this.adaptTrial * 1.25) {
      // The last step did not help: put the pixels back and leave it alone for a while.
      this.adaptive = Math.min(1, this.adaptive * 2);
      this.adaptTrial = 0;
      this.adaptBlockedUntil = now + 60_000;
      this.applySize();
      return;
    }
    if (enough || this.adaptive <= 0.25) {
      this.adaptTrial = 0;
      this.adaptSince = now;
      return;
    }
    this.adaptTrial = Math.max(1, rate);
    this.adaptive /= 2;
    this.adaptSince = now;
    this.applySize();
  }

  /**
   * Start decoders for the clips that come into the picture within the next second, so that cuts
   * play without a hitch: those of the timeline being played and those inside its compound clips,
   * each as the layer that will first draw it (see `upcomingVideo`).
   */
  private prewarm(frame: number): void {
    const upcoming: UpcomingClip[] = [];
    // Backwards, clips are entered at their ends, where a decoder would have to be started
    // differently; a shuttle in reverse is not warmed up for.
    if (this.state.rate >= 0) {
      const horizon = frame + Math.ceil(this.fps() * Math.max(1, this.state.rate));
      for (const l of upcomingVideo(this.project, frame, horizon)) {
        const assetId = l.clip.assetId;
        if (assetId) upcoming.push({ key: l.key, assetId, backwards: l.backwards, sourceTime: l.sourceTime });
      }
    }
    this.sources.prewarm(upcoming);
  }

  /** Display-referred pixels for scopes. */
  readScope(maxWidth?: number) {
    return this.compositor.readScope(maxWidth);
  }

  /** Convert a time in seconds to the nearest frame of this project. */
  secondsToFrame(seconds: number): number {
    return Math.round(secondsToFrames(seconds, this.project.settings));
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    if (this.pumpTimer) clearInterval(this.pumpTimer);
    if (this.restTimer) clearTimeout(this.restTimer);
    if (this.warmTimer) clearTimeout(this.warmTimer);
    if (this.sweepTimer) clearTimeout(this.sweepTimer);
    if (this.creepTimer) clearTimeout(this.creepTimer);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisibility);
    this.unlisten?.();
    this.ownFinder?.dispose();
    this.pieces?.dispose();
    this.graph?.dispose();
    void this.audioCtx?.close().catch(() => {});
    this.sources.dispose();
    this.library.dispose();
    this.compositor.dispose();
    this.stateListeners.clear();
    this.frameListeners.clear();
    this.drawListeners.clear();
  }
}
