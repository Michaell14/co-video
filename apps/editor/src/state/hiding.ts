/**
 * Hiding a face, a number plate or a password: what the screens call for it. The area is planned in
 * `hide.ts` of packages/core. Whoever hides something relies on it, so what is still seen elsewhere is
 * said each time and not only offered.
 */
import {
  animated,
  canMove,
  clipEnd,
  doubtPath,
  doubtsOf,
  effectsOf,
  everySequence,
  FACE,
  fxPath,
  fpsOf,
  hiddenAt,
  hideArea,
  hideOverAll,
  hideThereToo,
  isHiding,
  shownElsewhere,
  sourceTimeAt,
  type Clip,
  type Doubt,
  type EffectInstance,
  type FilmArea,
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

/** The areas that are hidden in a clip, the switched off ones too, in the order they were made: a new one goes first. */
export const hiddenAreas = (clip: Clip): EffectInstance[] => clip.effects.filter(isHiding).reverse();

/** Where the next area begins: the first of these places that has none yet, as far as they go. */
const PLACES = [FACE.x, 0.25, 0.75].flatMap((x) => [FACE.y, 0.75].map((y) => ({ ...FACE, x, y })));

/** A place for a new area in the clip `id` at `frame`, so that it does not lie over the one before. */
export function freePlace(p: Project, id: ID, frame: number): FilmArea {
  const clip = p.clips[id];
  const taken = hiddenAreas(clip).flatMap((fx) => hiddenAt(p, clip, fx.id, frame) ?? []);
  const free = PLACES.find(({ x, y }) =>
    taken.every((area) => Math.abs(area.x - x) > FACE.w / 2 || Math.abs(area.y - y) > FACE.h / 2),
  );
  return free ?? FACE;
}

/** Whether something is hidden in the clip as it is drawn now. */
export const hides = (clip: Clip): boolean => clip.effects.some((fx) => isHiding(fx) && fx.enabled);

/** Whether something is hidden in any clip of the project, on whichever timeline. */
export const hidesSomething = (p: Project): boolean =>
  Object.values(everySequence(p)).some(({ clips }) => Object.values(clips).some(hides));

/**
 * The clips of the open timeline in which something is hidden, or inside of which it is, in the order of
 * the film: [from, to) is where each of them is seen.
 */
export const hiddenPlaces = (p: Project): { id: ID; from: number; to: number }[] =>
  Object.values(p.clips)
    .filter(seenWith(p, hides))
    .map((c) => ({ id: c.id, from: c.start, to: clipEnd(c) }))
    .sort((a, b) => a.from - b.from);

/** The recording or the timeline a clip shows: what is hidden in one clip of it can be seen in another. */
const shows = (c: Clip): ID | null => c.seqId ?? c.assetId;

/**
 * The places of the open timeline at which a recording is seen in which something is hidden elsewhere,
 * by clips in which nothing is hidden: the same shot used twice, a piece put in again from the pool.
 */
export function barePlaces(p: Project): { id: ID; from: number; to: number }[] {
  const all = Object.values(everySequence(p)).flatMap(({ clips }) => Object.values(clips));
  const covered = new Set(all.filter((c) => c.type !== 'adjustment' && hides(c)).map(shows));
  covered.delete(null);
  if (!covered.size) return [];
  const bare = seenWith(p, (c) => covered.has(shows(c)) && !hides(c));
  return (
    Object.values(p.clips)
      // What is hidden in a compound clip as a whole is hidden in the clips inside it too.
      .filter((c) => bare(c) && !hides(c))
      .map((c) => ({ id: c.id, from: c.start, to: clipEnd(c) }))
      .sort((a, b) => a.from - b.from)
  );
}

/** Where in a clip an area that is hidden in it went by guess, or no longer went along. */
const unsureOf = (c: Clip): Doubt[] =>
  doubtsOf(c).filter(({ path }) =>
    c.effects.some((fx) => doubtPath({ kind: 'area', effectId: fx.id }) === path),
  );

/** The places of the open timeline at which that is so. Of a compound clip it is the whole of it. */
export function unsurePlaces(p: Project): { id: ID; from: number; to: number }[] {
  const unsure = seenWith(p, (c) => unsureOf(c).length > 0);
  return hiddenPlaces(p).flatMap(({ id, from, to }) => {
    const c = p.clips[id];
    if (!unsure(c)) return [];
    const own = unsureOf(c).map((d) => ({ id, from: c.start + d.from, to: c.start + d.to }));
    return own.length ? own : [{ id, from, to }];
  });
}

/** Asks of a clip of the open timeline whether it is seen and `is` so, or one of those inside of it. */
function seenWith(p: Project, is: (c: Clip) => boolean): (c: Clip) => boolean {
  const all = everySequence(p);
  const known = new Map<ID, boolean>();
  const inside = (seq: ID): boolean => {
    const before = known.get(seq);
    if (before !== undefined) return before;
    // One that shows itself shows nothing of itself.
    known.set(seq, false);
    const found = Object.values(all[seq]?.clips ?? {}).some(shown);
    known.set(seq, found);
    return found;
  };
  const shown = (c: Clip): boolean =>
    c.enabled && c.type !== 'audio' && (is(c) || (!!c.seqId && inside(c.seqId)));
  return (c) => !p.tracks[c.trackId]?.hidden && shown(c);
}

/** Whether the file is shown somewhere in the project with something hidden in it. */
export const hiddenInFile = (p: Project, assetId: ID): boolean =>
  Object.values(everySequence(p)).some(({ clips }) =>
    Object.values(clips).some((c) => c.assetId === assetId && hides(c)),
  );

/** What is said when a file is put behind a clip, or behind all of its own, in which something is hidden. */
export const PLACED_ON_OTHER =
  'What is hidden in it was placed on the file before. Look whether it still covers what it is to hide.';

/** The effects of a clip but for its look and for what hides something: those two are shown apart. */
export const otherEffects = (clip: Clip): EffectInstance[] => effectsOf(clip).filter((fx) => !isHiding(fx));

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

/** What of an area says where it lies, and by how much that can differ before it is another place. */
const LIES = { x: 0.004, y: 0.004, w: 0.004, h: 0.004, turn: 1 };
/** At how many frames of a clip its area is compared. */
const LOOKS = 9;

/**
 * Clips of the open timeline that hide the same area but at another place or in another way, because it
 * was changed in the clip `id` since. Only what both show of the recording counts: beyond that an area
 * that moves has a way of its own.
 */
export function otherwiseElsewhere(p: Project, id: ID, effectId: ID): ID[] {
  const clip = p.clips[id];
  const fx = clip?.effects.find((e) => e.id === effectId);
  if (!clip || !fx) return [];
  const moves = (c: Clip): boolean =>
    Object.keys(LIES).some((key) => (c.keyframes[fxPath(effectId, key)]?.length ?? 0) > 1);
  const [from, to] = partShown(p, clip);
  return Object.values(p.clips)
    .filter((c) => {
      const own = c.effects.find((e) => e.id === effectId);
      if (c.id === id || !own?.enabled || isLocked(p, c)) return false;
      if (Object.entries(fx.params).some(([key, v]) => !(key in LIES) && own.params[key] !== v)) return true;
      const [edit] = hideThereToo(p, id, effectId, [c.id]).edits;
      if (edit?.op !== 'updateClip') return false;
      const then: Clip = { ...c, ...edit.patch };
      const travels = moves(clip) || moves(c);
      for (let i = 0; i < LOOKS; i++) {
        const t = Math.round(((c.duration - 1) * i) / (LOOKS - 1));
        const at = sourceTimeAt(c, t, p);
        if (travels && (at < from || at > to)) continue;
        for (const [key, off] of Object.entries(LIES)) {
          const path = fxPath(effectId, key);
          const value = (of: Clip): number =>
            animated(of, path, t, Number(of.effects.find((e) => e.id === effectId)?.params[key] ?? 0));
          if (Math.abs(value(then) - value(c)) > off) return true;
        }
      }
      return false;
    })
    .map((c) => c.id);
}

/** Have the area in the clips `ids` where it is and as it is in the clip `id`. */
export function sameThereIn(s: WorkHost, id: ID, effectId: ID, ids: readonly ID[]): Worked {
  const r = hideThereTooIn(s, id, effectId, ids);
  return r.done
    ? { ...r, said: `It is the same in ${some(r.ids.length, 'other clip', 'other clips')} now.` }
    : r;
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
