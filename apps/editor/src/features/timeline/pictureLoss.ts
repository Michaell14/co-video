/**
 * Picture that a clip is without, although its file is there and opens.
 *
 * A file can be damaged in the middle, and it can have been cut off: a copy that broke off, a card
 * pulled out too early. Either costs the picture of a stretch and no more, and the last good frame is
 * held there. Which parts of a file are without one is kept for the file (`PictureLosses`): the
 * preview writes there what it finds, and where a file ends is known from the import on. Here that is
 * brought onto the clips, however they are cut, sped up or turned around, so that each can say it
 * where it lies: with a mark on the timeline, in its read-out, in the inspector and over the picture.
 * A compound clip says it of the clips inside it.
 */
import {
  clamp,
  clipEnd,
  framesShown,
  innerFrameAt,
  instanceState,
  sourceTimeAt,
  viewOf,
  type Asset,
  type Clip,
  type ID,
  type Project,
} from '@tandem/core';
import { PictureLosses, type PictureLoss } from '@tandem/engine';
import { filesOf, firstWhere, insideOf, type Stretch } from './compoundLook';
import { sameTimeline } from './layout';

/** Of a clip: a part that is missing with more behind it, everything from some place on, or all of it. */
export type LossKind = 'stretch' | 'rest' | 'all';

/** A stretch of the timeline in which a clip has no picture of its own to show. */
export interface PictureGap extends Stretch {
  lost: LossKind;
  /** The file that is without it. */
  assetId: ID;
  /** The file has been cut off, and this part of it is not there at all. Else it is damaged. */
  cut: boolean;
  /** What the decoder said, where one did. */
  cause: string;
}

const NONE: readonly PictureGap[] = [];
/** Seconds: a frame this close to a place in the file is the one at that place. */
const SAME_PLACE = 1e-3;
/**
 * Frames: two stretches this close are one. A decoder that comes upon damage gives up the last few
 * good frames in front of it as well, and with another run-up some of those are there after all.
 */
const CLOSE = 6;
/** The most clips that are looked at for one compound clip: see `faultInside`. */
const LOOKS = 20_000;

/** Which kind of loss a gap over `[from, to)` is to a clip over `[start, end)`. */
export const kindOf = (from: number, to: number, start: number, end: number): LossKind =>
  to < end ? 'stretch' : from > start ? 'rest' : 'all';

/**
 * The frames of a clip of `count` frames in which what it shows lies in `[lo, hi)`. `at` says what it
 * shows at a frame, and only ever goes one way as the clip plays: down when it plays backwards.
 */
export function framesWithin(
  count: number,
  backwards: boolean,
  at: (frame: number) => number,
  lo: number,
  hi: number,
): Stretch | null {
  const from = firstWhere(count, backwards ? (f) => at(f) < hi : (f) => at(f) >= lo);
  const to = firstWhere(count, backwards ? (f) => at(f) < lo : (f) => at(f) >= hi);
  return to > from ? { from, to } : null;
}

const isIn = ({ from, to }: PictureLoss, time: number): boolean =>
  time >= from - SAME_PLACE && time < to - SAME_PLACE;

/** What is missing of a file that the project says was cut off, however little else is known of it. */
const cutOf = (asset: Asset): PictureLoss | null =>
  asset.videoEnds === undefined ? null : { from: asset.videoEnds, to: Infinity, cut: true };

/**
 * The frames of the timeline in which a clip shows a part of its file between `from` and `to` seconds.
 * Past the end of the file a clip holds its last frame, as the renderer does.
 */
export function framesOf(clip: Clip, project: Project, from: number, to: number): Stretch | null {
  const length = clip.assetId ? (project.assets[clip.assetId]?.duration ?? 0) : 0;
  const at = (f: number): number => {
    const t = sourceTimeAt(clip, f, project);
    return length > 0 ? clamp(t, 0, Math.max(0, length - SAME_PLACE)) : Math.max(0, t);
  };
  const lo = from - SAME_PLACE;
  const found = framesWithin(clip.duration, clip.reverse, at, lo, to - SAME_PLACE);
  return found && { from: clip.start + found.from, to: clip.start + found.to };
}

/** What an answer was given from: a clip is asked about at every step of a drag, and seldom changes. */
interface Kept {
  behind: object | undefined;
  files: object | undefined;
  settings: Project['settings'];
  on: ID;
  version: number;
  gaps: readonly PictureGap[];
}

export class PictureMarks {
  /** What is known of the files. The preview of this project writes here what it finds. */
  readonly files = new PictureLosses();
  /** Goes up with every change of it. */
  private version = 0;
  private readonly kept = new WeakMap<Clip, Kept>();

  /** `changed` is told of every change, with the file it is about. */
  constructor(changed: (assetId: ID) => void) {
    this.files.onChange = (assetId) => {
      this.version++;
      changed(assetId);
    };
  }

  /**
   * The second of a file whose picture is seen at `time` of it: that of the last good frame where the
   * file is known to have none, and null where there is no good one in front.
   */
  shownAt(assetId: ID, time: number): number | null {
    const loss = this.files.of(assetId).find((l) => isIn(l, time));
    if (!loss) return time;
    return loss.from > SAME_PLACE ? loss.from - SAME_PLACE : null;
  }

  /** What is missing of a file: what was found, and where the project says that it was cut off. */
  ofFile(asset: Asset): readonly PictureLoss[] {
    const found = this.files.of(asset.id);
    const cut = cutOf(asset);
    return cut && !found.some((loss) => loss.cut) ? [...found, cut] : found;
  }

  /** What a file is without at `time` of it, in seconds as clips count them; null where it has a picture. */
  at(asset: Asset, time: number): PictureLoss | null {
    return this.ofFile(asset).find((l) => isIn(l, time)) ?? null;
  }

  private someOf(files: ReadonlySet<ID>, project: Project): boolean {
    for (const id of files) {
      const asset = project.assets[id];
      if (asset && this.ofFile(asset).length) return true;
    }
    return false;
  }

  /**
   * The stretches of the timeline `project` shows in which the clip, which lies on it, is without its
   * picture, in their order. There are more than a few frames between any two of them.
   */
  of(clip: Clip, project: Project): readonly PictureGap[] {
    if (clip.type !== 'video') return NONE;
    // Most projects have no such file, and most clips are of none.
    const asset = clip.assetId ? project.assets[clip.assetId] : undefined;
    if (clip.seqId != null) {
      if (!this.someOf(filesOf(project, clip), project)) return NONE;
    } else if (!asset || !this.ofFile(asset).length) return NONE;
    const behind = clip.seqId != null ? insideOf(project, clip.seqId) : undefined;
    const files = clip.seqId != null ? project.assets : asset;
    const { settings, seq: on } = project;
    const before = this.kept.get(clip);
    if (
      before?.version === this.version &&
      before.behind === behind &&
      before.files === files &&
      sameTimeline(before.settings, settings) &&
      before.on === on
    )
      return before.gaps;
    const gaps = this.look(clip, project, project, [], { left: LOOKS });
    this.kept.set(clip, { behind, files, settings, on, version: this.version, gaps });
    return gaps;
  }

  /** The same of a clip on the timeline `view` shows, which was come to through the sequences of `path`. */
  private look(
    clip: Clip,
    view: Project,
    p: Project,
    path: readonly ID[],
    walk: { left: number },
  ): readonly PictureGap[] {
    const found = clip.seqId != null ? this.inside(clip, view, p, path, walk) : this.ofItsFile(clip, view);
    if (!found.length) return NONE;
    // Two that all but touch are one to whoever looks at the clip, and the first of them says why.
    const gaps: PictureGap[] = [];
    for (const gap of found.sort((a, b) => a.from - b.from)) {
      const last = gaps.at(-1);
      if (last && gap.from <= last.to + CLOSE) last.to = Math.max(last.to, gap.to);
      else gaps.push({ ...gap });
    }
    for (const gap of gaps) gap.lost = kindOf(gap.from, gap.to, clip.start, clipEnd(clip));
    return gaps;
  }

  private ofItsFile(clip: Clip, view: Project): PictureGap[] {
    const asset = clip.assetId ? view.assets[clip.assetId] : undefined;
    if (!asset) return [];
    return this.ofFile(asset).flatMap((loss) => {
      const frames = framesOf(clip, view, loss.from, loss.to);
      if (!frames) return [];
      return { ...frames, lost: 'all', assetId: asset.id, cut: !!loss.cut, cause: loss.cause ?? '' };
    });
  }

  /** What the clips inside a compound clip are without, where they are seen through it. */
  private inside(
    clip: Clip,
    view: Project,
    p: Project,
    path: readonly ID[],
    walk: { left: number },
  ): PictureGap[] {
    const seq = clip.seqId as ID;
    const way = path.length ? path : [p.seq];
    if (instanceState(p, clip, way) !== 'ok') return [];
    const [from, to] = framesShown(view, clip);
    const within = viewOf(p, seq);
    const gaps: PictureGap[] = [];
    for (const c of Object.values(within.clips)) {
      if (--walk.left < 0) break;
      if (c.type !== 'video' || !c.enabled || within.tracks[c.trackId]?.hidden !== false) continue;
      if (c.start >= to || clipEnd(c) <= from) continue;
      for (const gap of this.look(c, within, p, [...way, seq], walk)) {
        const at = (f: number): number => innerFrameAt(clip, f, view);
        const frames = framesWithin(clip.duration, clip.reverse, at, gap.from, gap.to);
        if (frames) gaps.push({ ...gap, from: clip.start + frames.from, to: clip.start + frames.to });
      }
    }
    return gaps;
  }
}

/** The gravest of what a clip is without, which is what its one mark on the timeline says. */
export const gravestGap = (gaps: readonly PictureGap[]): PictureGap | null =>
  gaps.find((gap) => gap.lost !== 'stretch') ?? gaps[0] ?? null;
