/**
 * Timeline media caches: filmstrip thumbnails and audio waveform peaks.
 *
 * Both are generated lazily, off the critical path, from the same media the player decodes. Requests
 * made while drawing are remembered with a "wanted" tick, so whatever is on screen right now is
 * generated first, and thumbnails that were asked for under a view that has been scrolled or zoomed
 * away since are not generated at all.
 */
import type { Asset, Clip, Project } from '@tandem/core';
import {
  CanvasSink,
  MediaLibrary,
  Sound,
  soundEnd,
  type AudioProblem,
  type MediaResolver,
  type OpenMedia,
} from '@tandem/engine';
import { PictureMarks, type PictureGap } from './pictureLoss';
import { soundCutOff, SoundLosses, type SoundGap } from './soundLoss';

/** Told of the files something has come of since the last time; null says that it may be any of them. */
type Listener = (files: ReadonlySet<string> | null) => void;

class Emitter {
  private listeners = new Set<Listener>();
  private scheduled = false;
  private files: Set<string> | null = new Set();
  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  /**
   * Something of `file` has come, or with null of nobody knows which. Bursts of these are told of
   * together, once for each animation frame.
   */
  emit(file: string | null): void {
    if (file === null) this.files = null;
    else this.files?.add(file);
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      const files = this.files;
      this.files = new Set();
      for (const fn of Array.from(this.listeners)) fn(files);
    });
  }
}

const THUMB_HEIGHT = 72;
const MAX_THUMBS = 900;
/** Up to this many are kept while all of them are asked for by what is on the screen. */
const MAX_IN_VIEW = 2 * MAX_THUMBS;
/** Thumbnail time steps (seconds), coarse to fine. */
const STEPS = [64, 32, 16, 8, 4, 2, 1, 0.5, 0.25, 0.125];

interface Pending {
  assetId: string;
  time: number;
  wanted: number;
  /** The view of the timeline this was last asked for under: see `FilmstripCache.viewing`. */
  view: number;
}

/** Called with what an asset's file turned out to hold, each time one of the caches opens it. */
type Opened = (assetId: string, media: OpenMedia) => void;

export class FilmstripCache extends Emitter {
  /** Each with when it was last asked for, and under which view (see `viewing`). */
  private readonly thumbs = new Map<string, { bmp: ImageBitmap; used: number; view: number }>();
  private readonly pending = new Map<string, Pending>();
  private readonly sinks = new Map<string, Promise<{ sink: CanvasSink; start: number } | null>>();
  private readonly failed = new Set<string>();
  /** Thumbnails that do not decode, which are not asked for again, by the file they are of. */
  private readonly broken = new Map<string, Set<string>>();
  /** Those that show the last picture in front of a stretch that has none of its own. */
  private readonly standIns = new Map<string, Set<string>>();
  private tick = 0;
  private busy = false;
  private disposed = false;
  private view = 0;
  private viewed = { scrollX: 0, ppf: 0 };

  constructor(
    private readonly library: MediaLibrary,
    private readonly opened: Opened = () => {},
    /**
     * The second of a file whose picture is shown for the one at `time`: another one where the file is
     * known to have none there, as in the viewer, and null where there is none to show.
     */
    private readonly shownAt: (assetId: string, time: number) => number | null = (_, time) => time,
  ) {
    super();
  }

  /**
   * Say which stretch of the timeline is being painted, before asking for its thumbnails. Every
   * lane is painted again when the view scrolls or zooms and asks again for what it shows, so a
   * request that the latest view has not repeated is for a thumbnail that went out of sight, and
   * is dropped instead of being decoded behind the ones on screen. A lane that is painted again
   * for another reason (an edit, a thumbnail arriving) leaves the view, and with it the requests
   * of the other lanes, as they are.
   */
  viewing(scrollX: number, ppf: number): void {
    if (this.viewed.scrollX === scrollX && this.viewed.ppf === ppf) return;
    this.viewed = { scrollX, ppf };
    this.view++;
  }

  /** Step size to use for tiles that each cover `tileSeconds` of media. */
  static stepFor(tileSeconds: number): number {
    for (let i = STEPS.length - 1; i >= 0; i--) if (STEPS[i] >= tileSeconds * 0.75) return STEPS[i];
    return STEPS[0];
  }

  private static key(assetId: string, time: number): string {
    return `${assetId}@${time.toFixed(3)}`;
  }

  /**
   * Best thumbnail for `time`. Returns the exact bucket when cached; otherwise the nearest coarser
   * one (so there is always *something* to draw) while the exact frame is queued.
   */
  get(assetId: string, time: number, step: number): ImageBitmap | null {
    this.tick++;
    const bucket = Math.max(0, Math.round(time / step) * step);
    const exact = this.thumbs.get(FilmstripCache.key(assetId, bucket));
    if (exact) {
      exact.used = this.tick;
      exact.view = this.view;
      return exact.bmp;
    }
    if (this.shownAt(assetId, bucket) === null) return null;
    const k = FilmstripCache.key(assetId, bucket);
    if (!this.failed.has(assetId) && !this.broken.get(assetId)?.has(k)) {
      const p = this.pending.get(k);
      if (p) {
        p.wanted = this.tick;
        p.view = this.view;
      } else this.pending.set(k, { assetId, time: bucket, wanted: this.tick, view: this.view });
      void this.work();
    }
    for (const s of STEPS) {
      if (s <= step) continue;
      const t = this.thumbs.get(FilmstripCache.key(assetId, Math.max(0, Math.round(time / s) * s)));
      if (t) {
        t.used = this.tick;
        t.view = this.view;
        return t.bmp;
      }
    }
    return null;
  }

  private sinkFor(assetId: string) {
    let p = this.sinks.get(assetId);
    if (!p) {
      p = this.library.get(assetId).then((m) => {
        if (m) this.opened(assetId, m);
        if (!m || !m.video || !m.videoDecodable) return null;
        return { sink: new CanvasSink(m.video, { height: THUMB_HEIGHT, poolSize: 2 }), start: m.videoStart };
      });
      this.sinks.set(assetId, p);
    }
    return p;
  }

  private async work(): Promise<void> {
    if (this.busy || this.disposed) return;
    this.busy = true;
    try {
      while (this.pending.size && !this.disposed) {
        for (const [k, p] of this.pending) if (p.view !== this.view) this.pending.delete(k);
        // Most recently wanted request decides which asset we serve next.
        let top: Pending | null = null;
        for (const p of this.pending.values()) if (!top || p.wanted > top.wanted) top = p;
        if (!top) break;
        const assetId = top.assetId;
        const batch = Array.from(this.pending.values())
          .filter((p) => p.assetId === assetId)
          .sort((a, b) => b.wanted - a.wanted)
          .slice(0, 10)
          .sort((a, b) => a.time - b.time);
        for (const p of batch) this.pending.delete(FilmstripCache.key(p.assetId, p.time));
        const opened = await this.sinkFor(assetId).catch(() => null);
        if (!opened) {
          this.failed.add(assetId);
          for (const [k, p] of this.pending) if (p.assetId === assetId) this.pending.delete(k);
          continue;
        }
        const left = await this.decode(assetId, opened, batch);
        // One that does not decode takes the decoder with it, and with that all that were asked for
        // behind it: each of them is tried by itself, and the ones that fail again are at fault.
        for (const p of left) {
          const again = this.disposed ? null : await this.sinkFor(assetId).catch(() => null);
          if (again && (await this.decode(assetId, again, [p])).length) this.note(this.broken, p);
        }
        this.evict();
        // Stay polite to the main thread between batches.
        await new Promise((r) => setTimeout(r, 0));
      }
    } finally {
      this.busy = false;
    }
  }

  /**
   * Make the thumbnails of `batch`, all of one file and in their order. Returns those that are still
   * to be made because the decoder failed: the one it failed at, and all behind it.
   */
  private async decode(
    assetId: string,
    { sink, start }: { sink: CanvasSink; start: number },
    batch: readonly Pending[],
  ): Promise<readonly Pending[]> {
    let i = 0;
    const at = batch.map((p) => this.shownAt(assetId, p.time) ?? p.time);
    try {
      for await (const wrapped of sink.canvasesAtTimestamps(at.map((time) => time + start))) {
        const p = batch[i];
        const standsIn = at[i++] !== p.time;
        if (this.disposed) continue;
        if (!wrapped) {
          // There is no picture there, and none the next time it is asked for.
          this.note(this.broken, p);
          continue;
        }
        const bmp = await createImageBitmap(wrapped.canvas);
        this.thumbs.set(FilmstripCache.key(assetId, p.time), { bmp, used: this.tick, view: p.view });
        if (standsIn) this.note(this.standIns, p);
        this.emit(assetId);
      }
    } catch (err) {
      this.sinks.delete(assetId);
      // The media handle is replaced when a download finishes mid-batch; the tiles simply get
      // requested again on the next paint.
      if ((err as Error)?.name === 'InputDisposedError') return [];
      if (batch.length > 1 || i > 0) return batch.slice(i);
      console.warn('[filmstrip]', err);
      return batch;
    }
    return [];
  }

  private note(which: Map<string, Set<string>>, { assetId, time }: Pending): void {
    let keys = which.get(assetId);
    if (!keys) which.set(assetId, (keys = new Set()));
    keys.add(FilmstripCache.key(assetId, time));
  }

  /** What is known of the picture of a file has changed: thumbnails that were made by it are made anew. */
  revise(assetId: string): void {
    this.broken.delete(assetId);
    for (const k of this.standIns.get(assetId) ?? []) {
      this.thumbs.get(k)?.bmp.close();
      this.thumbs.delete(k);
    }
    this.standIns.delete(assetId);
  }

  /**
   * Let go of those that were not asked for the longest. A lane is painted again only where it
   * changes, so one that has been on the screen all the time may have been asked for long ago: those
   * of the view that is shown go after all others, and only when there are far too many.
   */
  private evict(): void {
    if (this.thumbs.size <= MAX_THUMBS) return;
    const entries = Array.from(this.thumbs.entries()).sort(
      ([, a], [, b]) => a.view - b.view || a.used - b.used,
    );
    for (const [k, v] of entries.slice(0, this.thumbs.size - MAX_THUMBS + 100)) {
      if (v.view === this.view && this.thumbs.size <= MAX_IN_VIEW) break;
      v.bmp.close();
      this.thumbs.delete(k);
    }
  }

  forget(assetId: string): void {
    this.sinks.delete(assetId);
    this.failed.delete(assetId);
    this.revise(assetId);
  }

  dispose(): void {
    this.disposed = true;
    for (const v of this.thumbs.values()) v.bmp.close();
    this.thumbs.clear();
    this.pending.clear();
  }
}

export interface Waveform {
  /** Peak magnitude (0…1) per bucket. */
  peaks: Float32Array;
  perSecond: number;
  /** Seconds analysed so far. */
  loaded: number;
  done: boolean;
  /** Some of the file's sound, or all of it, did not decode or could not be read: it is not drawn. */
  broken: boolean;
}

export const PEAKS_PER_SECOND = 100;

export class WaveformCache extends Emitter {
  private readonly waves = new Map<string, Waveform>();
  private readonly queue: string[] = [];
  private busy = false;
  private disposed = false;

  constructor(
    private readonly library: MediaLibrary,
    private readonly opened: Opened = () => {},
    /**
     * Called for a file whose sound has a decoder here and still gave nothing, with what the
     * decoder said.
     */
    private readonly silent: (assetId: string, media: OpenMedia, cause: string) => void = () => {},
    /** Called once a file's waveform is all there is of it: read to its end, or found to have none. */
    private readonly finished: (assetId: string) => void = () => {},
  ) {
    super();
  }

  /** Whether the waveform of the file has been read as far as it goes. */
  done(assetId: string): boolean {
    return this.waves.get(assetId)?.done ?? false;
  }

  get(assetId: string, duration: number): Waveform | null {
    let w = this.waves.get(assetId);
    if (!w) {
      w = {
        peaks: new Float32Array(Math.max(1, Math.ceil(duration * PEAKS_PER_SECOND) + 2)),
        perSecond: PEAKS_PER_SECOND,
        loaded: 0,
        done: false,
        broken: false,
      };
      this.waves.set(assetId, w);
      this.queue.push(assetId);
      void this.work();
    }
    return w;
  }

  private async work(): Promise<void> {
    if (this.busy || this.disposed) return;
    this.busy = true;
    try {
      while (this.queue.length && !this.disposed) {
        const assetId = this.queue.shift()!;
        const w = this.waves.get(assetId)!;
        try {
          const media = await this.library.get(assetId);
          if (media) this.opened(assetId, media);
          if (!media || !media.audio || !media.audioDecodable) {
            w.done = true;
            this.finished(assetId);
            this.emit(assetId);
            continue;
          }
          // What will not decode stays flat, as it stays silent when played.
          const sound = new Sound(assetId, media.audio, undefined, soundEnd(media));
          const buffers = sound.buffers(undefined, undefined, ({ lost, cause, cut }) => {
            // There is no more of a file that was cut off, however often it is read.
            if (!cut) w.broken = true;
            if (lost !== 'all' || this.disposed) return;
            this.silent(assetId, media, cause);
          });
          let lastEmit = 0;
          let lastYield = performance.now();
          for await (const { buffer, timestamp } of buffers) {
            if (this.disposed) return;
            const t0 = timestamp - media.audioStart;
            const sr = buffer.sampleRate;
            const per = sr / PEAKS_PER_SECOND;
            for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) {
              const data = buffer.getChannelData(c);
              // Sample sparsely inside each bucket: plenty for a picture, several times faster.
              const stride = Math.max(1, Math.floor(per / 24));
              for (let i = 0; i < data.length; i += stride) {
                const b = Math.floor((t0 * sr + i) / per);
                if (b < 0 || b >= w.peaks.length) continue;
                const v = data[i] < 0 ? -data[i] : data[i];
                if (v > w.peaks[b]) w.peaks[b] = v;
              }
            }
            w.loaded = t0 + buffer.duration;
            const now = performance.now();
            if (now - lastEmit > 300) {
              lastEmit = now;
              this.emit(assetId);
            }
            if (now - lastYield > 12) {
              await new Promise((r) => setTimeout(r, 0));
              lastYield = performance.now();
            }
          }
        } catch (err) {
          // The project was closed while this file was being read: nobody is left to tell.
          if (this.disposed) return;
          if ((err as Error)?.name === 'InputDisposedError') {
            // The file moved underneath us (finished downloading): start this one over.
            w.peaks.fill(0);
            w.loaded = 0;
            this.queue.push(assetId);
            continue;
          }
          console.warn('[waveform]', err);
          w.broken = true;
        }
        w.done = true;
        this.finished(assetId);
        this.emit(assetId);
      }
    } finally {
      this.busy = false;
    }
  }

  /**
   * The file's bytes moved. A waveform that drew the file's sound is kept: it is the same sound,
   * wherever the bytes are now. One that drew none of it, or broke off, is read again, for what it
   * found (nothing to read, no more to read, or nothing that decodes) is what has to be asked anew.
   */
  forget(assetId: string): void {
    const w = this.waves.get(assetId);
    if (w && !w.done) return;
    if (w && (w.loaded === 0 || w.broken)) this.waves.delete(assetId);
  }

  dispose(): void {
    this.disposed = true;
    this.waves.clear();
  }
}

/** What of an asset's file this browser cannot decode: it has no decoder for it, or the one it has gives nothing. */
export interface DecodeFault {
  picture: boolean;
  sound: boolean;
  /** What the decoder said of the sound, where there is one and it gave nothing. */
  cause?: string;
}

/** Caches for one open project. */
export class TimelineMedia {
  readonly library: MediaLibrary;
  readonly film: FilmstripCache;
  readonly wave: WaveformCache;
  private readonly posters = new Map<string, HTMLImageElement>();
  private readonly faults = new Map<string, DecodeFault>();
  /**
   * Files whose sound the browser says it can decode, and of which it decoded nothing: what the
   * decoder said of each.
   */
  private readonly soundless = new Map<string, string>();
  /** Sound the preview played clips without: a part of it, where the rest of the file decodes. */
  private readonly lost = new SoundLosses();
  /** Where the sound of files ends that turned out to be cut off when they were opened, in seconds. */
  private readonly soundEnds = new Map<string, number>();
  /** The stretches of files that have no picture. The preview writes there what it finds. */
  readonly pictures = new PictureMarks((assetId) => {
    this.film.revise(assetId);
    this.faultsChanged();
  });
  /**
   * By file, clips the preview played none of whose sound decoded, and the project it played:
   * kept until the file's waveform has found out whether any of the file's sound decodes.
   */
  private readonly unsettled = new Map<string, Map<string, { problem: AudioProblem; project: Project }>>();
  private readonly faultListeners = new Set<() => void>();
  private faultsVersion = 0;

  constructor(resolver: MediaResolver) {
    this.library = new MediaLibrary(resolver);
    const opened: Opened = (assetId, media) => this.noteFault(assetId, media);
    this.film = new FilmstripCache(this.library, opened, (assetId, time) =>
      this.pictures.shownAt(assetId, time),
    );
    this.wave = new WaveformCache(
      this.library,
      opened,
      (assetId, media, cause) => {
        // Sound that is not in the file any more is no matter of a decoder.
        if (media.audioEnds != null) return;
        this.soundless.set(assetId, cause);
        // Said of the file from here on, and not of its clips as well.
        if (this.lost.forgetAsset(assetId)) this.faultsChanged();
        this.noteFault(assetId, media);
      },
      (assetId) => this.settle(assetId),
    );
  }

  private faultsChanged(): void {
    this.faultsVersion++;
    // The lanes are painted again as well: a stretch without a picture is marked on the filmstrip.
    this.film.emit(null);
    for (const fn of Array.from(this.faultListeners)) fn();
  }

  /**
   * Whether the file can be decoded is known once it has been opened, which the caches do for
   * every asset the timeline shows. The verdict is kept by asset, so that what draws a clip can
   * say why its picture is black or its sound silent without opening the file itself. Sound that
   * has a decoder and gave nothing when its waveform was read counts as sound without one: it is
   * as silent, and for the same reason.
   */
  private noteFault(assetId: string, media: OpenMedia): void {
    this.noteEnds(assetId, media);
    const cause = this.soundless.get(assetId);
    const fault: DecodeFault = {
      picture: !!media.video && !media.videoDecodable,
      sound: !!media.audio && (!media.audioDecodable || cause !== undefined),
    };
    if (fault.sound && cause) fault.cause = cause;
    const before = this.faults.get(assetId);
    const same =
      (before?.picture ?? false) === fault.picture &&
      (before?.sound ?? false) === fault.sound &&
      before?.cause === fault.cause;
    if (same) return;
    if (fault.picture || fault.sound) this.faults.set(assetId, fault);
    else this.faults.delete(assetId);
    this.faultsChanged();
  }

  /**
   * Where a file ends that was cut off. The asset says so for one that was found to be when it was
   * imported (`Asset.videoEnds`); one from before that was asked finds out here.
   */
  private noteEnds(assetId: string, { videoEnds, audioEnds }: OpenMedia): void {
    if (videoEnds != null) this.pictures.files.lose(assetId, { from: videoEnds, to: Infinity, cut: true });
    if (audioEnds == null || this.soundEnds.get(assetId) === audioEnds) return;
    this.soundEnds.set(assetId, audioEnds);
    this.faultsChanged();
  }

  /** What this browser cannot decode of the asset's file, as far as the file has been opened. */
  fault(assetId: string): DecodeFault | null {
    return this.faults.get(assetId) ?? null;
  }

  /**
   * What the preview's mixer said of a clip of `project`, the project it plays. Sound that would
   * not decode is kept by clip (see `SoundLosses`), for whatever shows the clip to say. Of a file
   * none of whose sound decodes it is said of the file instead, as a fault of its sound. So a clip
   * of which nothing decoded waits for the file's waveform, which reads all of it, to find out
   * which it is: before that is known, it is neither.
   */
  heard(problem: AudioProblem, project: Project): void {
    const { assetId } = problem;
    if (this.soundless.has(assetId)) return;
    const asset = project.assets[assetId];
    // Where the file ends is said of its clips already, and not once more when one is played.
    if (problem.cut && this.soundEnd(assetId, project) !== null) return;
    if (problem.reason === 'decode-error' && problem.lost === 'all' && asset && !this.wave.done(assetId)) {
      let clips = this.unsettled.get(assetId);
      if (!clips) this.unsettled.set(assetId, (clips = new Map()));
      // Inside a compound clip there can be several clips of one file, told apart by their keys.
      const clip = `${problem.clipId} ${problem.key ?? ''}`;
      if (!clips.has(clip)) clips.set(clip, { problem, project });
      this.wave.get(assetId, asset.duration);
      return;
    }
    if (this.lost.note(problem, project)) this.faultsChanged();
  }

  /** The waveform of a file is read: what waited for it is said of the clips, or of the file. */
  private settle(assetId: string): void {
    const clips = this.unsettled.get(assetId);
    if (!clips) return;
    this.unsettled.delete(assetId);
    if (this.soundless.has(assetId)) return;
    let changed = false;
    for (const { problem, project } of clips.values()) changed = this.lost.note(problem, project) || changed;
    if (changed) this.faultsChanged();
  }

  /** Where the sound of a file ends that was cut off, in seconds; null for one that is not known to be. */
  private soundEnd(assetId: string, project: Project): number | null {
    return project.assets[assetId]?.audioEnds ?? this.soundEnds.get(assetId) ?? null;
  }

  /**
   * The sound the clip, as it is in `project`, is known to play without. It changes with what
   * `subscribeFaults` tells of.
   */
  soundLost(clip: Clip, project: Project): readonly SoundGap[] {
    const heard = this.lost.of(clip, project);
    const cut = soundCutOff(clip, project, (id) => this.soundEnd(id, project));
    return cut ? [cut, ...heard] : heard;
  }

  /** The second at which a file ends that is known to be cut off, its picture or its sound; else null. */
  endOf(asset: Asset): number | null {
    const picture = this.pictures.ofFile(asset).find((loss) => loss.cut)?.from ?? null;
    const sound = asset.audioEnds ?? this.soundEnds.get(asset.id) ?? null;
    return picture === null ? sound : sound === null ? picture : Math.min(picture, sound);
  }

  /** The stretches in which the clip, as it is in `project`, is known to be without its picture. */
  pictureLost(clip: Clip, project: Project): readonly PictureGap[] {
    return this.pictures.of(clip, project);
  }

  /** The project changed: what was heard of clips that are gone or play something else is let go. */
  follow(project: Project): void {
    if (this.lost.keep(project)) this.faultsChanged();
  }

  subscribeFaults = (fn: () => void): (() => void) => {
    this.faultListeners.add(fn);
    return () => this.faultListeners.delete(fn);
  };

  getFaultsVersion = (): number => this.faultsVersion;

  /** The asset's embedded poster frame, decoded once. Used until real thumbnails arrive. */
  poster(assetId: string, dataUrl: string | null): HTMLImageElement | null {
    if (!dataUrl) return null;
    let img = this.posters.get(assetId);
    if (!img) {
      img = new Image();
      img.onload = () => this.film.emit(assetId);
      img.src = dataUrl;
      this.posters.set(assetId, img);
    }
    return img.complete && img.naturalWidth > 0 ? img : null;
  }

  /** An asset's bytes moved (e.g. finished downloading): reopen it. */
  refresh(assetId: string): void {
    this.library.invalidate(assetId);
    this.soundless.delete(assetId);
    this.unsettled.delete(assetId);
    this.pictures.files.forget(assetId);
    const ended = this.soundEnds.delete(assetId);
    if (this.lost.forgetAsset(assetId) || ended) this.faultsChanged();
    this.film.forget(assetId);
    this.wave.forget(assetId);
    this.film.emit(assetId);
  }

  dispose(): void {
    this.film.dispose();
    this.wave.dispose();
    this.library.dispose();
  }
}
