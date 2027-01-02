/**
 * Taking the shaking out of a clip: what the screens call for it. The engine finds out how the camera
 * moved (`media/steady.ts`), in a worker, and what each frame is to be moved by is kept with the clip
 * (`steady.ts` of packages/core).
 *
 * The first time a clip is looked through whole. Later only what it does not have yet is, when it was
 * pulled out. Like following, looking takes a while, and nothing is planned before it is over.
 */
import {
  applyEdits,
  canSteady,
  formatClock,
  missingSteady,
  STEADY_LONGEST,
  steadyClip,
  type Asset,
  type Clip,
  type Edit,
  type ID,
  type Project,
  type ProjectSettings,
  type SteadyPath,
} from '@tandem/core';
import { watch, type Steadied } from '@tandem/engine';
import { NOT_HERE, notToBeSeen, type WatchHost } from './following';
import {
  isLocked,
  LOCKED,
  lockedStay,
  made,
  mayNot,
  not,
  sentences,
  some,
  TOOK_NOTHING,
  type Worked,
  type WorkHost,
} from './works';

/**
 * How a clip stands. `none`: nothing was done to it. `on`, `off`: it is steady all along, or would be if
 * it were switched on. `part`: it was pulled out beyond what was looked through, or shows another file
 * now, and is to be looked at once more. `inside`: a compound clip, whose clips are steadied inside it.
 * `never`: a still, a title, a held frame, a sound.
 */
export type SteadyState = 'none' | 'on' | 'off' | 'part' | 'inside' | 'never';

export function steadyState(p: Project, clip: Clip): SteadyState {
  if (clip.seqId && clip.type === 'video') return 'inside';
  if (!canSteady(clip)) return 'never';
  if (!clip.steady) return 'none';
  if (!clip.steady.enabled) return 'off';
  return missingSteady(p, clip).length ? 'part' : 'on';
}

/** What is said of a clip in the state `part`. */
export const STEADY_PART = 'A part of it is not steadied yet.';

const looked = new WeakMap<Clip, { asset: Asset | undefined; settings: ProjectSettings; part: boolean }>();

/** Whether a clip is in the state `part`. The timeline asks it of every clip, with each of its pictures. */
export function isPartSteady(p: Project, clip: Clip): boolean {
  if (!clip.steady?.enabled) return false;
  const asset = clip.assetId ? p.assets[clip.assetId] : undefined;
  const { settings } = p;
  const known = looked.get(clip);
  if (known && known.asset === asset && known.settings === settings) return known.part;
  const part = steadyState(p, clip) === 'part';
  looked.set(clip, { asset, settings, part });
  return part;
}

/** What to say beside a compound clip instead of offering it. */
export const STEADY_INSIDE = 'Open the compound clip to steady the clips inside.';

export const STEADY_TOO_LONG =
  'That is more than ten minutes of video. Cut the clip, and steady the parts that need it.';

/** How long what there is to look at is for a clip, in seconds. */
const unseen = (p: Project, clip: Clip): number =>
  missingSteady(p, clip).reduce((sum, { from, to }) => sum + to - from, 0);

/** Whether more would have to be looked at for a clip than can be. */
export const isTooLong = (p: Project, clip: Clip): boolean => unseen(p, clip) > STEADY_LONGEST;

/** How much larger the clip is drawn now so that its moving edges are not seen: "8%". */
export function steadyZoom(clip: Clip): string {
  const { steady } = clip;
  const more = steady?.enabled ? (steady.zoom - 1) * steady.strength : 0;
  return `${Math.round(more * 100)}%`;
}

export interface SteadyAsk {
  /** 0 to 1, for clips that have none yet. All of it without this. */
  strength?: number;
  signal?: AbortSignal;
  /** Told how far it is, from 0 to 1, over all clips. */
  onProgress?: (share: number) => void;
}

const HARDLY = 1.006;
/** From this share on it is said that nothing could be told of parts of a clip. */
const BLIND = 0.2;

/**
 * Take the shaking out of the video clips among `ids`. One step for all of them, once all are looked
 * through. A clip that has been steadied and was pulled out is looked at only where that is new.
 */
export async function steadyIn(s: WatchHost, ids: readonly ID[], ask: SteadyAsk = {}): Promise<Worked> {
  const no = mayNot(s);
  if (no) return not(no);
  const p = s.store.get();
  const videos = ids.flatMap((id) => (p.clips[id] && canSteady(p.clips[id]) ? [p.clips[id]] : []));
  if (!videos.length)
    return not(
      ids.some((id) => p.clips[id]?.seqId && p.clips[id].type === 'video')
        ? STEADY_INSIDE
        : 'Choose a video first. The shaking can only be taken out of a video.',
    );
  const free = videos.filter((c) => !isLocked(p, c));
  if (!free.length) return not(LOCKED);

  // What there is to look at, clip by clip.
  const jobs = free.map((clip) => ({ clip, stretches: missingSteady(p, clip), long: unseen(p, clip) }));
  if (free.some((clip) => isTooLong(p, clip))) return not(STEADY_TOO_LONG);
  const all = Math.max(
    1e-6,
    jobs.reduce((sum, { long }) => sum + long, 0),
  );
  const seen: { clip: Clip; found: Steadied[] }[] = [];
  let gone = 0;
  try {
    for (const { clip, stretches } of jobs) {
      const at = stretches.length ? await s.thumbs.library.where(clip.assetId!) : null;
      if (stretches.length && !at) return not(NOT_HERE);
      const found: Steadied[] = [];
      for (const stretch of stretches) {
        const long = stretch.to - stretch.from;
        const onProgress = (share: number): void => ask.onProgress?.((gone + share * long) / all);
        found.push(await watch(at!, { what: 'steady', ...stretch }, { signal: ask.signal, onProgress }));
        gone += long;
      }
      seen.push({ clip, found });
    }
  } catch (err) {
    return not(notToBeSeen(err));
  }

  const now = s.store.get();
  let work = now;
  const edits: Edit[] = [];
  const done: Clip[] = [];
  let quiet = 0;
  /** Of those that hardly shake, as far as could be seen: the ones where next to nothing could be. */
  let dark = 0;
  for (const { clip, found } of seen) {
    const c = work.clips[clip.id];
    // Somebody took the clip away, locked its track or gave it another file meanwhile.
    if (!c || c.assetId !== clip.assetId || isLocked(work, c)) continue;
    const paths = found.map((f): SteadyPath => f.path);
    const more = found.length
      ? steadyClip(work, c.id, paths, ask.strength)
      : c.steady && !c.steady.enabled
        ? [{ op: 'updateClip' as const, id: c.id, patch: { steady: { ...c.steady, enabled: true } } }]
        : [];
    if (!more.length) continue;
    const next = applyEdits(work, more);
    if (!clip.steady && (next.clips[c.id].steady?.zoom ?? 1) < HARDLY) {
      if (found.some((f) => f.blind > BLIND)) dark++;
      else quiet++;
      continue;
    }
    work = next;
    edits.push(...more);
    done.push(next.clips[c.id]);
  }
  if (!done.length)
    return not(
      dark
        ? 'It is too dark or too blurred to see how the camera moved. Nothing was changed.'
        : quiet
          ? some(quiet, 'clip hardly shakes', 'clips hardly shake')
              .replace(/^1 clip/, 'This clip')
              .concat('. There is nothing to take out.')
          : seen.every(({ clip }) => clip.steady && now.clips[clip.id])
            ? 'It is steady already.'
            : 'The clip was changed while it was looked at. Try again.',
    );
  const stopped = mayNot(s);
  if (stopped) return not(stopped);
  if (!made(s, edits)) return not(TOOK_NOTHING);

  const told = seen.filter(({ clip }) => done.some((c) => c.id === clip.id)).flatMap(({ found }) => found);
  const largest = done.reduce((a, b) => (b.steady!.zoom > a.steady!.zoom ? b : a));
  const broke = seen.find(({ found }) => found.some((f) => f.damaged !== null));
  return {
    done: true,
    ids: done.map((c) => c.id),
    said: sentences(
      done.length === 1
        ? `The shaking is taken out. The picture is ${steadyZoom(largest)} larger, so that its edges stay hidden.`
        : `The shaking is taken out of ${done.length} clips. They are up to ${steadyZoom(largest)} larger, so that their edges stay hidden.`,
      told.some((f) => f.held > 0.1) && 'It shakes by more than that hides, so some of it stays.',
      (dark > 0 || told.some((f) => f.blind > BLIND)) &&
        'Where it is too dark or too blurred to see how the camera moved, it stays as it is.',
      broke &&
        `The file cannot be read from ${formatClock(broke.found.find((f) => f.damaged !== null)!.damaged!)} on.`,
      quiet > 0 && `${some(quiet, 'other clip hardly shakes', 'other clips hardly shake')}.`,
      lockedStay(videos.length - free.length),
    ),
  };
}

/**
 * Switch it on or off, or set how much of the shaking is taken out, for the clips among `ids` that were
 * steadied. One step.
 */
export function setSteady(
  s: WorkHost,
  ids: readonly ID[],
  to: { enabled?: boolean; strength?: number },
): Worked {
  const no = mayNot(s);
  if (no) return not(no);
  const p = s.store.get();
  const clips = ids.flatMap((id) => (p.clips[id]?.steady ? [p.clips[id]] : []));
  const free = clips.filter((c) => !isLocked(p, c));
  if (!free.length) return not(clips.length ? LOCKED : 'Take the shaking out of a clip first.');
  const edits = free.map((c): Edit => {
    const steady = { ...c.steady!, ...to };
    return { op: 'updateClip', id: c.id, patch: { steady } };
  });
  if (!made(s, edits)) return not('');
  return {
    done: true,
    ids: free.map((c) => c.id),
    said: sentences(
      to.enabled === false && 'The picture shakes as it was filmed.',
      to.enabled === true && 'The shaking is taken out.',
      lockedStay(clips.length - free.length),
    ),
  };
}

/** Take it away altogether: what was found out goes as well. */
export function unsteady(s: WorkHost, ids: readonly ID[]): Worked {
  const no = mayNot(s);
  if (no) return not(no);
  const p = s.store.get();
  const clips = ids.flatMap((id) => (p.clips[id]?.steady ? [p.clips[id]] : []));
  const free = clips.filter((c) => !isLocked(p, c));
  if (!free.length) return not(clips.length ? LOCKED : '');
  if (
    !made(
      s,
      free.map((c): Edit => ({ op: 'updateClip', id: c.id, patch: { steady: null } })),
    )
  )
    return not(TOOK_NOTHING);
  return {
    done: true,
    ids: free.map((c) => c.id),
    said: sentences('The picture shakes as it was filmed.', lockedStay(clips.length - free.length)),
  };
}
