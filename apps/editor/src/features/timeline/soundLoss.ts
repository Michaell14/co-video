/**
 * Sound the preview played a clip without.
 *
 * A file's sound can fail to decode in part: a damaged stretch of it, or everything from where
 * the decoder stopped. The clip still plays, silent there, and the mixer says so as it plays
 * (`Player.onAudioProblem`), again every time the clip is played. What it said is kept here by
 * clip, one of a kind, so that the clip can say it where it lies: with a mark on the timeline, in
 * its read-out, and in the inspector. A compound clip says it of the clips inside it.
 */
import {
  clipEnd,
  findClip,
  frameOfMedia,
  mediaAt,
  secondsToFrames,
  type Clip,
  type ID,
  type Project,
} from '@tandem/core';
import type { AudioProblem } from '@tandem/engine';
import { soundsIn } from './compoundLook';

/** A part of a clip's sound with sound behind it, or everything from some place on. */
export type SoundLossKind = 'stretch' | 'rest';

/** Sound a clip is without, as it is shown. */
export interface SoundGap {
  lost: SoundLossKind;
  /** The frame of the timeline at which the silence begins, where the mixer could say. */
  frame: number | null;
  /** What the decoder said. */
  cause: string;
}

const KINDS: readonly SoundLossKind[] = ['stretch', 'rest'];
/** Seconds: two places this close are one, told apart only by the rounding on their way here. */
const SAME_PLACE = 1e-6;
const NONE: readonly SoundGap[] = [];

interface Loss {
  /**
   * Where the silence begins, in seconds of the clip's file as `Clip.sourceIn` counts them. A
   * place in the file, not on the timeline: the clip can be moved, slipped or trimmed since.
   * Null where the mixer could not say (a clip that plays backwards).
   */
  source: number | null;
  cause: string;
}

/** What was heard of a clip, which was of this file and played this way round then. */
interface Heard {
  assetId: ID;
  reverse: boolean;
  /** Of each kind the places it was heard at, the first of the file first. */
  losses: Record<SoundLossKind, Loss[]>;
}

/**
 * The most places of one kind that are kept for a clip. Each stretch of a damaged file is a place,
 * and so is where someone began to play in the middle of one.
 */
const MOST_PLACES = 64;

/** Whether the clip is still the one the mixer spoke of: the same file, played the same way round. */
const same = (heard: Heard, clip: Clip | undefined): clip is Clip =>
  !!clip && clip.type === 'audio' && clip.assetId === heard.assetId && clip.reverse === heard.reverse;

/** Whether a clip, as it is now, plays the place in its file where the silence begins. */
function plays(clip: Clip, project: Project, loss: Loss): boolean {
  if (loss.source === null) return true;
  // How many frames into the clip it plays the place, whether or not it reaches that far.
  const at = frameOfMedia(clip, loss.source, project);
  // Along a ramp the way back from a place to its frame is found by iteration, and comes out a
  // hair to either side of a whole frame: a place where the clip ends is not one it plays.
  if (clip.ramp) return at > -1e-6 && at < clip.duration - 1e-6;
  return at > -1e-6 && at < clip.duration;
}

/** The frame of the timeline at which a clip plays the place, or null where that cannot be said. */
const frameOf = (clip: Clip, project: Project, loss: Loss): number | null =>
  loss.source === null
    ? null
    : clip.start + Math.max(0, Math.floor(frameOfMedia(clip, loss.source, project) + 1e-6));

const placeOf = (loss: Loss): number => loss.source ?? -Infinity;

export class SoundLosses {
  /**
   * By the clip whose file it is, wherever that clip lies. What was heard of one inside a compound
   * clip is known in every compound clip that plays the same place of it, and to the clip itself
   * when the compound clip is opened.
   */
  private readonly heard = new Map<ID, Heard>();

  /**
   * Take in what the mixer said of a clip of `project`, the project it was playing. Returns
   * whether that was news. Only sound that would not decode is kept: a file that is missing or
   * has no decoder is known by other means, and is the matter of the file, not of the clip.
   */
  note(problem: AudioProblem, project: Project): boolean {
    if (problem.reason !== 'decode-error') return false;
    const clip = speaksOf(problem, project);
    if (!clip || clip.assetId !== problem.assetId) return false;
    // Nothing of what was asked for is, to a clip that was entered part-way, the rest of it.
    const kind: SoundLossKind = problem.lost === 'stretch' ? 'stretch' : 'rest';
    // The mixer plays a clip on a ramp by the clip's own clock, and says where on the timeline
    // the silence fell: the same clock gives the place in the file.
    const source =
      problem.at === undefined || clip.reverse
        ? null
        : mediaAt(clip, secondsToFrames(problem.at, project.settings) - clip.start, project);
    const loss: Loss = { source, cause: problem.cause ?? '' };
    // A place the clip does not play, at its end or beyond, is none of the clip's sound.
    if (!plays(clip, project, loss)) return false;
    let heard = this.heard.get(clip.id);
    if (!heard || !same(heard, clip)) {
      heard = { assetId: problem.assetId, reverse: clip.reverse, losses: { stretch: [], rest: [] } };
      this.heard.set(clip.id, heard);
    }
    const places = heard.losses[kind];
    // The same place is no news, however often the clip is played.
    if (places.some((l) => l.source === source || Math.abs(placeOf(l) - placeOf(loss)) <= SAME_PLACE))
      return false;
    // One of a kind is shown for a clip, at the first place that it plays.
    const first = places.find((l) => plays(clip, project, l));
    const shown = !first || placeOf(loss) < placeOf(first);
    // What is lost from one place on is lost from every later one as well.
    if (kind === 'rest' && !shown) return false;
    if (!shown && places.length >= MOST_PLACES) return false;
    places.push(loss);
    places.sort((a, b) => placeOf(a) - placeOf(b));
    if (places.length > MOST_PLACES) places.pop();
    // A later stretch changes nothing for the clip, but a compound clip may play that one alone.
    return shown || problem.key !== undefined;
  }

  /**
   * What the clip, as it is on the timeline `project` shows, is known to play without. For the
   * sound of a compound clip that is what the clips heard through it are without, in the frames
   * in which they are.
   */
  of(clip: Clip, project: Project): readonly SoundGap[] {
    if (!this.heard.size) return NONE;
    if (clip.seqId != null) return clip.type === 'audio' ? this.inside(clip, project) : NONE;
    const heard = this.heard.get(clip.id);
    if (!heard || !same(heard, clip)) return NONE;
    const gaps: SoundGap[] = [];
    for (const lost of KINDS) {
      const loss = heard.losses[lost].find((l) => plays(clip, project, l));
      if (!loss) continue;
      const at = frameOf(clip, project, loss);
      gaps.push({ lost, frame: at === null ? null : Math.min(clipEnd(clip) - 1, at), cause: loss.cause });
    }
    return gaps.length ? gaps : NONE;
  }

  private inside(compound: Clip, project: Project): readonly SoundGap[] {
    const first: Partial<Record<SoundLossKind, SoundGap>> = {};
    const earlier = (a: number | null, b: number | null): boolean => (a ?? -1) < (b ?? -1);
    for (const { voice, from, to } of soundsIn(project, compound)) {
      const heard = this.heard.get(voice.clip.id);
      if (!heard || !same(heard, voice.clip)) continue;
      for (const lost of KINDS) {
        for (const loss of heard.losses[lost]) {
          if (!plays(voice.clip, project, loss)) continue;
          let frame = frameOf(voice.clip, project, loss);
          // From where decoding stopped nothing is heard, in a part that begins after it neither.
          if (frame !== null && lost === 'rest') frame = Math.max(from, frame);
          if (frame !== null && (frame < from || frame >= to)) continue;
          const known = first[lost];
          if (!known || earlier(frame, known.frame)) first[lost] = { lost, frame, cause: loss.cause };
          break;
        }
      }
    }
    const gaps = KINDS.flatMap((lost) => first[lost] ?? []);
    return gaps.length ? gaps : NONE;
  }

  /** The file behind an asset changed: what was heard of its clips was heard of another file. */
  forgetAsset(assetId: ID): boolean {
    let changed = false;
    for (const [id, heard] of this.heard) {
      if (heard.assetId !== assetId) continue;
      this.heard.delete(id);
      changed = true;
    }
    return changed;
  }

  /**
   * The project changed: let go of what was heard of clips that are gone, that are of another
   * file now or play the other way round, or that no longer play the place. Whatever is still
   * true of such a clip is said again when it is next played. A clip is looked for on every
   * timeline of the project: one inside a compound clip is still there when that is closed.
   */
  keep(project: Project): boolean {
    let changed = false;
    for (const [id, heard] of this.heard) {
      const clip = findClip(project, id)?.clip;
      if (same(heard, clip)) {
        for (const kind of KINDS) {
          const left = heard.losses[kind].filter((loss) => plays(clip, project, loss));
          if (left.length === heard.losses[kind].length) continue;
          heard.losses[kind] = left;
          changed = true;
        }
        if (heard.losses.stretch.length || heard.losses.rest.length) continue;
      } else changed = true;
      this.heard.delete(id);
    }
    return changed;
  }
}

/**
 * The clip whose file the mixer spoke of, as it lies on the timeline that is played: the clip it
 * named or, where that is a compound clip, the one inside it. Undefined when the project has it
 * no more.
 */
function speaksOf(problem: AudioProblem, project: Project): Clip | undefined {
  const clip = Object.hasOwn(project.clips, problem.clipId) ? project.clips[problem.clipId] : undefined;
  if (!clip || problem.key === undefined) return clip;
  return soundsIn(project, clip).find((heard) => heard.voice.key === problem.key)?.voice.clip;
}

/** The graver of what a clip is without, which is what its one mark on the timeline says. */
export const gravest = (gaps: readonly SoundGap[]): SoundGap | null =>
  gaps.find((gap) => gap.lost === 'rest') ?? gaps[0] ?? null;
