/**
 * Hiding a face, a number plate or a password: what the screens call for it. The area is planned in
 * `hide.ts` of packages/core. Whoever hides something relies on it, so what is still seen elsewhere is
 * said each time and not only offered.
 */
import {
  canMove,
  fpsOf,
  hideArea,
  hideOverAll,
  hideThereToo,
  isHiding,
  shownElsewhere,
  sourceTimeAt,
  type Clip,
  type EffectInstance,
  type HideOptions,
  type ID,
  type Project,
} from '@tandem/core';
import {
  isLocked,
  LOCKED,
  made,
  mayNot,
  not,
  sentences,
  some,
  TOOK_NOTHING,
  type Worked,
  type WorkHost,
} from './works';

export interface Hid extends Worked {
  /** The clip the area is on, which can be a new layer, and its effect: what is then selected and framed. */
  clipId: ID | null;
  effectId: ID | null;
  /** Clips that still show what is hidden here, on every timeline: what `hideThereTooIn` is offered for. */
  elsewhere: ID[];
}

const nothing = (said: string): Hid => ({ ...not(said), clipId: null, effectId: null, elsewhere: [] });

/** The areas that are hidden in a clip, the switched off ones too. */
export const hiddenAreas = (clip: Clip): EffectInstance[] => clip.effects.filter(isHiding);

/** Hide what is seen in `opts.area` at `frame`, all along the clip `id`. */
export function hideIn(s: WorkHost, id: ID, frame: number, opts?: HideOptions): Hid {
  const no = mayNot(s);
  if (no) return nothing(no);
  const r = hideArea(s.store.get(), id, frame, opts);
  if (r.why === 'locked') return nothing(LOCKED);
  if (r.why === 'outside')
    return nothing('That lies beside the picture. Put the frame on what is to be hidden.');
  if (!r.clipId || !r.effectId) return nothing('Choose a video or a picture first.');
  if (!made(s, r.edits)) return nothing(TOOK_NOTHING);
  const elsewhere = shownElsewhere(s.store.get(), r.clipId, r.effectId);
  return {
    done: true,
    ids: [r.clipId],
    clipId: r.clipId,
    effectId: r.effectId,
    elsewhere,
    said: sentences('This area is hidden in the whole clip.', stillSeen(elsewhere.length)),
  };
}

const stillSeen = (n: number): string | false =>
  n > 0 &&
  `${some(n, 'other clip', 'other clips')} of the same recording ${n === 1 ? 'does' : 'do'} not hide it.`;

/** From which second of its file to which the clip shows it. */
function partShown(p: Project, clip: Clip): [from: number, to: number] {
  const ends = [0, clip.duration - 1].map((t) => sourceTimeAt(clip, t, p));
  return [Math.min(...ends), Math.max(...ends)];
}

/**
 * How many of `others` show a part of the recording that the clip `id` does not, when the area moves in it:
 * where it would have to be there, nobody has said.
 */
function beyond(p: Project, id: ID, effectId: ID, others: readonly ID[]): number {
  const clip = p.clips[id];
  const moves = Object.entries(clip.keyframes).some(
    ([path, kfs]) => path.startsWith(`fx:${effectId}:`) && kfs.length > 1,
  );
  if (!moves) return 0;
  const [from, to] = partShown(p, clip);
  // A picture more or less makes no difference.
  const near = 1 / fpsOf(p.settings) + 1e-6;
  return others.filter((other) => {
    const [first, last] = partShown(p, p.clips[other]);
    return first < from - near || last > to + near;
  }).length;
}

/** Hide the same area in the other clips of the recording, `ids` or all that still show it. */
export function hideThereTooIn(s: WorkHost, id: ID, effectId: ID, ids?: readonly ID[]): Worked {
  const no = mayNot(s);
  if (no) return not(no);
  const p = s.store.get();
  const others = ids ?? shownElsewhere(p, id, effectId);
  const r = hideThereToo(p, id, effectId, others);
  const away = r.left.filter((other) => !p.clips[other]).length;
  const locked = r.left.length - away;
  const stay = sentences(
    locked > 0 &&
      `${some(locked, 'clip', 'clips')} on a locked track still ${locked === 1 ? 'shows' : 'show'} it.`,
    away > 0 &&
      `${some(away, 'clip', 'clips')} on another timeline still ${away === 1 ? 'shows' : 'show'} it. Open that timeline to hide it there.`,
  );
  if (!r.edits.length) return not(stay || 'No other clip shows it.');
  if (!made(s, r.edits)) return not(TOOK_NOTHING);
  const unknown = beyond(p, id, effectId, r.changed);
  return {
    done: true,
    ids: r.changed,
    said: sentences(
      `Hidden in ${some(r.changed.length, 'more clip', 'more clips')}.`,
      unknown > 0 &&
        `${some(unknown, 'clip shows', 'clips show')} other parts of the recording too, where the area may lie beside what it is to hide. Look there.`,
      stay,
    ),
  };
}

/** Hide a place of the film from `start` to `end`, whatever is seen there, titles too unless they are to be `seen`. */
export function hideOverAllIn(
  s: WorkHost,
  start: number,
  end: number,
  opts?: HideOptions & { titles?: 'seen' | 'hidden' },
): Hid {
  const no = mayNot(s);
  if (no) return nothing(no);
  const p = s.store.get();
  const r = hideOverAll(p, start, end, opts);
  if (!made(s, r.edits) || !r.clipId) return nothing(TOOK_NOTHING);
  const seconds = Number((s.store.get().clips[r.clipId].duration / fpsOf(p.settings)).toFixed(1));
  return {
    done: true,
    ids: [r.clipId],
    clipId: r.clipId,
    effectId: r.effectId,
    elsewhere: [],
    said: `This place of the film is hidden for ${some(seconds, 'second', 'seconds')}. It stays where it is when a picture moves.`,
  };
}

/** Whether something can be hidden in this clip: what decides whether it is offered. */
export const canHide = (p: Project, clip: Clip | undefined): boolean =>
  !!clip && (canMove(clip) || clip.type === 'adjustment') && !isLocked(p, clip);
