/**
 * What goes when something is put over clips that are there, and what is said about it. Picture and
 * sound that are linked are one shot to the person: where a shot with sound is put over it, the sound
 * goes with its picture. A picture that has no sound replaces pictures alone, and the voice goes on
 * under it: one sees which picture goes, and would have to listen to find out that something else did.
 * Pure functions of the project, for every edit that overwrites: a drop, a paste, an insert.
 */
import {
  applyEdits,
  calledIn,
  clearTracks,
  clipAt,
  clipEnd,
  clipsOnTrack,
  framesToSeconds,
  linkedIds,
  splitClips,
  trackLabel,
  trackVolumeAt,
  tracksOf,
  type Clip,
  type Edit,
  type ID,
  type Project,
  type ProjectStore,
  type Span,
} from '@tandem/core';
import { spell, wasOrWere } from '../features/timeline/trimLabel';
import { ducks } from './ducking';

/** A stretch of a track that something is about to be put on. */
export interface Stretch {
  trackId: ID;
  start: number;
  end: number;
  /** What is put there is a picture that brings no sound. */
  silent?: boolean;
}

/** Which of the clips that are put somewhere together are pictures that bring no sound with them. */
export function silentAmong(held: readonly Clip[]): (c: Clip) => boolean {
  const heard = new Set(held.flatMap((c) => (c.type === 'audio' && c.linkId ? [c.linkId] : [])));
  return (c) => c.type !== 'audio' && !(c.linkId && heard.has(c.linkId));
}

/** A clip that most of was taken away from, or all of it. */
export interface Lost {
  clip: Clip;
  whole: boolean;
}

/** A clip that something was taken away from, but not most of it, and how many of its frames. */
export interface Shortened {
  clip: Clip;
  frames: number;
}

export interface MadeWay {
  edits: Edit[];
  lost: Lost[];
  shortened: Shortened[];
}

const NONE: ReadonlySet<ID> = new Set();

const overlap = (c: Clip, [from, to]: Span): number => Math.min(clipEnd(c), to) - Math.max(c.start, from);
const meets = (a: Span, b: Span): boolean => a[0] < b[1] && b[0] < a[1];

/** Stretches of one track in order, and as one where they meet: how the functions below want them. */
function inOrder(spans: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/**
 * Those of `spans`, which are in order, that a clip has frames in. They are looked up and not gone
 * through: with some thousand clips in the hand there are as many of them, and this is asked for
 * every clip at every step of the pointer.
 */
function over(c: Clip, spans: readonly Span[]): Span[] {
  let [lo, hi] = [0, spans.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid][1] <= c.start) lo = mid + 1;
    else hi = mid;
  }
  const found: Span[] = [];
  for (let i = lo; i < spans.length && spans[i][0] < clipEnd(c); i++) found.push(spans[i]);
  return found;
}

/** What is left of a clip once `spans`, in order, have been taken out of the track it is on. */
function leftOf(c: Clip, spans: readonly Span[]): Span[] {
  const pieces: Span[] = [];
  let cursor = c.start;
  for (const [from, to] of over(c, spans)) {
    if (from > cursor) pieces.push([cursor, from]);
    cursor = to;
  }
  if (cursor < clipEnd(c)) pieces.push([cursor, clipEnd(c)]);
  return pieces;
}

/** The sounds linked to a clip that an edit may touch: not on a locked track, and not `moving` themselves. */
const soundsOf = (p: Project, c: Clip, moving: ReadonlySet<ID>): Clip[] =>
  linkedIds(p, c.id)
    .map((id) => p.clips[id])
    .filter((s) => s.id !== c.id && s.type === 'audio' && !moving.has(s.id) && !p.tracks[s.trackId]?.locked);

/**
 * A picture without sound that is laid into the middle of a shot leaves the sound of that shot as it
 * is, and the sound would then belong to two pictures: moved or deleted, either one would take all
 * of it along. So the sound is cut where the second picture begins, which nobody hears, and each
 * picture has the sound it starts. Returns the edits for that, to be made before the overwriting.
 */
function soundsShared(p: Project, { trackId, start, end }: Stretch, moving: ReadonlySet<ID>): Edit[] {
  if (p.tracks[trackId]?.kind !== 'video') return [];
  const shot = clipAt(p, trackId, start);
  if (!shot || moving.has(shot.id) || shot.start >= start || clipEnd(shot) <= end) return [];
  const sounds = soundsOf(p, shot, moving).filter((c) => c.start < end && clipEnd(c) > end);
  return sounds.length ? splitClips(p, [shot.id, ...sounds.map((c) => c.id)], end).edits : [];
}

/**
 * Clear the stretches `onto` of what lies on them, except for the clips in `moving`, which are the
 * ones being put there. With `linked`, a picture that is cut into or replaced takes its own sound
 * with it: over the same frames, and what would be left of that sound under none of the picture. Not
 * so where what comes is silent.
 */
export function makeWay(
  p: Project,
  onto: readonly Stretch[],
  { linked, moving = NONE }: { linked: boolean; moving?: ReadonlySet<ID> },
): MadeWay {
  const asked = new Map<ID, Span[]>();
  const clear = (trackId: ID, span: Span): void => {
    const spans = asked.get(trackId);
    if (spans) spans.push(span);
    else asked.set(trackId, [span]);
  };
  for (const { trackId, start, end } of onto) if (end > start) clear(trackId, [start, end]);

  if (linked) {
    const given = new Map(Array.from(asked, ([trackId, spans]) => [trackId, inOrder(spans)]));
    for (const trackId of given.keys()) {
      if (p.tracks[trackId]?.kind !== 'video') continue;
      const spans = inOrder(
        onto.flatMap((s): Span[] => (s.trackId === trackId && !s.silent ? [[s.start, s.end]] : [])),
      );
      for (const picture of clipsOnTrack(p, trackId)) {
        if (moving.has(picture.id) || !over(picture, spans).length) continue;
        // Whatever is left of the shot in the picture, on this track or on another.
        const pieces = linkedIds(p, picture.id)
          .map((id) => p.clips[id])
          .filter((c) => c.type !== 'audio')
          .flatMap((c) => leftOf(c, given.get(c.trackId) ?? []));
        for (const sound of soundsOf(p, picture, moving)) {
          for (const [from, to] of over(sound, spans))
            clear(sound.trackId, [Math.max(from, sound.start), Math.min(to, clipEnd(sound))]);
          for (const rest of leftOf(sound, spans)) {
            if (!pieces.some((piece) => meets(piece, rest))) clear(sound.trackId, rest);
          }
        }
      }
    }
  }

  const regions = new Map(Array.from(asked, ([trackId, spans]) => [trackId, inOrder(spans)]));
  const lost: Lost[] = [];
  const shortened: Shortened[] = [];
  for (const [trackId, spans] of regions) {
    for (const clip of clipsOnTrack(p, trackId)) {
      if (moving.has(clip.id)) continue;
      const kept = leftOf(clip, spans).reduce((sum, [from, to]) => sum + to - from, 0);
      if (kept * 2 < clip.duration) lost.push({ clip, whole: kept === 0 });
      else if (kept < clip.duration) shortened.push({ clip, frames: clip.duration - kept });
    }
  }
  lost.sort((a, b) => a.clip.start - b.clip.start);
  shortened.sort((a, b) => a.clip.start - b.clip.start);
  let on = p;
  const shared: Edit[] = [];
  for (const stretch of onto) {
    if (!stretch.silent) continue;
    const edits = soundsShared(on, stretch, moving);
    if (edits.length) on = applyEdits(on, edits);
    shared.push(...edits);
  }
  return { edits: [...shared, ...clearTracks(on, regions, moving)], lost, shortened };
}

/**
 * The sound track that a shot goes to with its sound when its picture is laid on `picture`: the one
 * the sound of the shot it covers there is on. Null when it covers none with sound of its own, and
 * when something else is on that track in the stretch `sound` that would be overwritten with it.
 */
export function soundTrackUnder(
  p: Project,
  picture: Stretch,
  sound: Span = [picture.start, picture.end],
  moving: ReadonlySet<ID> = NONE,
): ID | null {
  const under = new Set<ID>();
  const frames = new Map<ID, number>();
  for (const c of clipsOnTrack(p, picture.trackId)) {
    const covered = overlap(c, [picture.start, picture.end]);
    if (moving.has(c.id) || covered <= 0) continue;
    for (const s of soundsOf(p, c, moving)) {
      under.add(s.id);
      frames.set(s.trackId, (frames.get(s.trackId) ?? 0) + covered);
    }
  }
  const [best] = Array.from(frames).sort((a, b) => b[1] - a[1]);
  if (!best) return null;
  const inTheWay = clipsOnTrack(p, best[0]).some(
    (c) => !under.has(c.id) && !moving.has(c.id) && overlap(c, sound) > 0,
  );
  return inTheWay ? null : best[0];
}

/**
 * The shots that `clips` are, and their names in one phrase. A shot is named once, by its picture,
 * however many clips it is made of, and a sound whose picture is not among them as its sound.
 */
function shotsOf(p: Project, clips: readonly Clip[]): { shots: Clip[]; named: string } {
  const pictures = new Set(clips.flatMap((clip) => (clip.type !== 'audio' ? linkedIds(p, clip.id) : [])));
  const shots = clips.filter((clip) => clip.type !== 'audio' || !pictures.has(clip.id));
  const names = shots.map((clip) => {
    const name = `“${calledIn(p, clip)}”`;
    const partners = clip.type === 'audio' ? linkedIds(p, clip.id) : [];
    return partners.some((id) => p.clips[id].type !== 'audio') ? `the sound of ${name}` : name;
  });
  const named = names.length < 3 ? names.join(' and ') : `${names[0]} and ${names.length - 1} other clips`;
  return { shots, named };
}

/** The sentence that says which clips are gone, or null when none are. */
export function replacedNotice(p: Project, lost: readonly Lost[]): string | null {
  const { shots, named } = shotsOf(
    p,
    lost.map(({ clip }) => clip),
  );
  if (!shots.length) return null;
  if (!lost.some(({ clip, whole }) => whole && shots.includes(clip))) return `Most of ${named} was replaced.`;
  const were = shots.length === 1 ? 'was' : 'were';
  return `${named[0].toUpperCase()}${named.slice(1)} ${were} replaced.`;
}

/** Two levels this close, in dB, sound the same. */
const SAME_LEVEL = 0.5;

/**
 * What becomes of a sound that lies on another track than it did: a track has a fader, points that
 * move it, and a level it goes down to while somebody speaks, and the sound goes by those of the track
 * it is on. Null when nothing is heard of it.
 */
function levelNow(p: Project, sound: Clip, from: ID): string | null {
  const { audio } = tracksOf(p);
  const soloed = audio.some((t) => t.solo);
  const [was, is] = [from, sound.trackId].map((id) => audio.find((t) => t.id === id));
  if (!was || !is) return null;
  const heard = [was, is].map((t) => !t.muted && (!soloed || t.solo));
  if (!heard[1]) return heard[0] ? 'is not heard' : null;
  if (!heard[0]) return 'is heard';

  const [start, end] = [sound.start, clipEnd(sound)].map((f) => framesToSeconds(f, p.settings));
  const marks = [was, is]
    .flatMap((t) => (t.volumeKeys ?? []).map((k) => k.t))
    .filter((t) => t > start && t < end);
  const at = [start, ...marks, end].sort((a, b) => a - b);
  // Between two points as well: a line that holds its level goes over to the next one at once.
  const by = at
    .flatMap((t, i) => (i ? [(at[i - 1] + t) / 2, t] : [t]))
    .map((t) => trackVolumeAt(is, t) - trackVolumeAt(was, t));
  const louder = by.some((d) => d > SAME_LEVEL);
  const quieter = by.some((d) => d < -SAME_LEVEL);
  if (louder && quieter) return 'has a different volume';
  if (louder || quieter) return louder ? 'is louder' : 'is quieter';
  // One of the two goes down while somebody speaks, and the other does not.
  if (ducks(was) === ducks(is)) return null;
  return ducks(is) ? 'is lowered for voices' : 'is not lowered for voices';
}

/**
 * The sentence for sounds that a piece was replaced of, though not most of it: nobody sees a hole in
 * a voice. Null when there are none, and for those whose picture is named among the `lost` already.
 */
export function cutSoundNotice(
  p: Project,
  shortened: readonly Shortened[],
  lost: readonly Lost[],
): string | null {
  const pictureOf = (sound: Clip, among: readonly { clip: Clip }[]): Clip | undefined => {
    const partners = new Set(linkedIds(p, sound.id));
    return among.find(({ clip }) => clip.type !== 'audio' && partners.has(clip.id))?.clip;
  };
  const sounds = shortened.filter(({ clip }) => clip.type === 'audio' && !pictureOf(clip, lost));
  if (!sounds.length) return null;
  const pictures = sounds.map(({ clip }) => pictureOf(clip, shortened));
  const along = pictures.some(Boolean) ? `, with ${sounds.length > 1 ? 'their' : 'its'} sound` : '';
  const { named } = shotsOf(
    p,
    sounds.map(({ clip }, i) => pictures[i] ?? clip),
  );
  if (sounds.length > 1) return `Parts of ${named} were replaced${along}.`;
  const length = spell(sounds[0].frames, p.settings);
  return `${length} of ${named} ${wasOrWere(length)} replaced${along}.`;
}

/**
 * The sentence for clips that an undo or a redo brought back to frames that somebody else has put
 * something on since, or null when there are none, and what the other track makes of their sound.
 * `p` is the project with them where they are now, and `from` the track that each was to be on.
 */
export function gaveWayNotice(p: Project, gone: ProjectStore['gaveWay']): string | null {
  const there = gone.filter(({ id }) => Object.hasOwn(p.clips, id));
  const { shots, named } = shotsOf(
    p,
    there.map(({ id }) => p.clips[id]),
  );
  if (!shots.length) return null;
  const sounds = there.flatMap(({ id, from }) => {
    const sound = p.clips[id];
    const change = sound.type === 'audio' ? levelNow(p, sound, from) : null;
    return change ? [{ sound, change }] : [];
  });
  const where = (clip: Clip): string => trackLabel(p, p.tracks[clip.trackId]);
  if (shots.length > 1)
    return (
      `There is something else where ${named} were, so they are on other tracks now.` +
      (sounds.length ? ' Some of them sound louder or quieter there.' : '')
    );
  const [shot] = shots;
  const text = `There is something else where ${named} was, so it is on ${where(shot)} now.`;
  if (!sounds.length) return text;
  const [{ sound, change }] = sounds;
  return `${text} ${sound === shot ? `It ${change} there.` : `Its sound ${change} on ${where(sound)}.`}`;
}
