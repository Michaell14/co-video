/**
 * Picture and sound of one recording that have come apart: by how much, and the two ways of putting
 * them right, which are to move one of them along the timeline and to slip what it shows. Pure
 * functions of the project.
 */
import {
  applyEdits,
  clipEnd,
  hasSourceTime,
  linkedIds,
  memoByRef,
  slipClips,
  sourcePerFrame,
  sourceTimeAt,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import { makeWay, type Lost } from './makeWay';

/** How far a clip lies from where it would be in sync with the other half of its recording. */
export interface Drift {
  /** By how many frames it comes later than the other, or, below zero, earlier. Never 0. */
  frames: number;
  /** The other half. */
  other: ID;
}

/**
 * Whether two clips are the picture and the sound of one recording, running alike: linked, from one
 * file or one compound clip, at the same constant speed and in the same direction. On a speed ramp
 * no one number says how far apart they are, and a freeze frame is in sync with nothing.
 */
const ofOneTake = (a: Clip, b: Clip): boolean =>
  (a.type === 'audio') !== (b.type === 'audio') &&
  a.assetId === b.assetId &&
  a.seqId === b.seqId &&
  a.speed === b.speed &&
  a.reverse === b.reverse &&
  ![a, b].some((c) => c.ramp || c.freeze || !hasSourceTime(c.type) || (!c.assetId && !c.seqId));

function apart(p: Project, clip: Clip): Drift | null {
  let nearest: Drift | null = null;
  for (const id of linkedIds(p, clip.id)) {
    const other = p.clips[id];
    if (!other || other.id === clip.id || !ofOneTake(clip, other)) continue;
    // What the two would show at one and the same frame, wherever each of them begins and ends.
    const seconds = sourceTimeAt(other, -other.start, p) - sourceTimeAt(clip, -clip.start, p);
    const frames = Math.round(seconds / sourcePerFrame(clip, p)) * (clip.reverse ? -1 : 1);
    // A sound that has been cut has more than one piece in the link: it counts from the nearest.
    if (!nearest || Math.abs(frames) < Math.abs(nearest.frames)) nearest = { frames, other: other.id };
  }
  return nearest?.frames ? nearest : null;
}

const found = memoByRef((clips: Project['clips']) => ({ clips, drifts: new Map<string, Drift | null>() }));

/** How far `clip` is out of sync with the other half of its recording; null when it is not, or has none. */
export function driftOf(p: Project, clip: Clip): Drift | null {
  if (!clip.linkId) return null;
  const { drifts } = found(p.clips);
  // The length of a frame counts as well as the clips do.
  const key = `${clip.id} ${p.settings.fpsNum}/${p.settings.fpsDen}`;
  let drift = drifts.get(key);
  if (drift === undefined) drifts.set(key, (drift = apart(p, clip)));
  return drift;
}

/** A number of frames as a clip says it: "+5" and "−5", and from a second on "+1:05". */
export function driftText(frames: number, settings: Project['settings']): string {
  const rate = Math.round(settings.fpsNum / settings.fpsDen);
  const n = Math.abs(frames);
  const [seconds, rest] = [Math.floor(n / rate), n % rate];
  return `${frames < 0 ? '−' : '+'}${seconds ? `${seconds}:${String(rest).padStart(2, '0')}` : n}`;
}

/** The same in words, of the clip: "5 frames later than its sound". */
export function driftSpoken(clip: Clip, frames: number): string {
  const n = Math.abs(frames);
  const other = clip.type === 'audio' ? 'picture' : 'sound';
  return `${n} frame${n === 1 ? '' : 's'} ${frames > 0 ? 'later' : 'earlier'} than its ${other}`;
}

export type SyncHow = 'move' | 'slip';

export interface Synced {
  edits: Edit[];
  /** Clips that most of was covered by a clip that moved. */
  lost: Lost[];
  /** Why a clip stays as it is; the others are put right all the same. */
  refused: string | null;
}

const TOO_EARLY =
  'It would begin before the start of the timeline. Slip it into sync, or move the other clip.';
const TOO_SHORT =
  'There is not enough of the file left to slip it. Move it into sync, or slip the other clip.';

/**
 * Put each of `ids` in sync with the other half of its recording, which stays as it is. Moved, a
 * clip goes over what is in its way, as a clip that is dropped there does; what it covers keeps its
 * own picture or sound. Slipped, it stays where it is and shows another part of its file.
 */
export function syncEdits(p: Project, ids: readonly ID[], how: SyncHow): Synced {
  const out: Synced = { edits: [], lost: [], refused: null };
  let on = p;
  for (const id of ids) {
    const clip = on.clips[id];
    const drift = clip && driftOf(on, clip);
    if (!drift) continue;
    let edits: Edit[];
    if (how === 'move') {
      const start = clip.start - drift.frames;
      if (start < 0) {
        out.refused = TOO_EARLY;
        continue;
      }
      const onto = { trackId: clip.trackId, start, end: clipEnd(clip) - drift.frames };
      const way = makeWay(on, [onto], { linked: false, moving: new Set([id]) });
      out.lost.push(...way.lost);
      edits = [...way.edits, { op: 'updateClip', id, patch: { start } }];
    } else edits = slipClips(on, [id], drift.frames);
    const after = applyEdits(on, edits);
    // The slip stops where the file does.
    if (driftOf(after, after.clips[id])) {
      out.refused = TOO_SHORT;
      continue;
    }
    out.edits.push(...edits);
    on = after;
  }
  return out;
}
