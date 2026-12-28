/**
 * The captions under an edit that ripples. They are written to the words of the film, one after the
 * other with hardly a pause, so there is next to never room for them to close up behind a shot that
 * goes, and a track without room stays where it is (see `rippleDelete`): every caption after the cut
 * would then stand beside its words. So the caption tracks do not go by room. Each caption stays on
 * the shot it was put on, as a marker does, and what was said in time that is taken out goes with it.
 */
import {
  clipAt,
  clipEnd,
  clipsOnTrack,
  fpsOf,
  heldWords,
  moveWords,
  rippledEnd,
  tracksOf,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import { isCaptionTrack, rippledFrame, sameClock, sameMedia, type RippleSpan } from './edits';

/** Seconds: what is left of a caption that was cut into and is shown for less than this is not left there. */
export const CAPTION_SEEN = 0.5;

/** What the edits of a ripple do to the film, and which of the caption tracks they leave to be taken along. */
function readRipple(p: Project, edits: readonly Edit[]) {
  const lanes = new Set<ID>();
  for (const t of Object.values(p.tracks))
    if (isCaptionTrack(t) && !t.locked && !clipsOnTrack(p, t.id).some((c) => c.linkId)) lanes.add(t.id);
  const patches = new Map<ID, Partial<Clip>>();
  const gone = new Set<ID>();
  let film = false;
  for (const e of edits) {
    if (e.op === 'addClip') lanes.delete(e.clip.trackId);
    if (e.op !== 'updateClip' && e.op !== 'removeClip') continue;
    const c = p.clips[e.id];
    if (!c) continue;
    film ||= !isCaptionTrack(p.tracks[c.trackId]);
    if (e.op === 'removeClip') gone.add(e.id);
    else {
      patches.set(e.id, { ...patches.get(e.id), ...e.patch });
      if (e.patch.trackId) lanes.delete(e.patch.trackId);
      // A caption that somebody trims or moves to another track is what the edit is about.
      if (Object.keys(e.patch).some((key) => key !== 'start')) lanes.delete(c.trackId);
    }
  }
  return { lanes, patches, gone, film };
}

/**
 * The `edits` of a ripple with the captions of every unlocked caption track kept on what they were
 * written to. `p` is the project before it, and `spans` what it did to time. A caption goes with the
 * shot it begins on, and is as long as what is left under it. Over a shot that has got another speed it
 * is shown for as long as its words now take, and words that have a time of their own keep to what
 * they were said over. One that was cut into and is left for less than `least` seconds goes. The same
 * list when nothing has to be otherwise.
 */
export function withCaptions(
  p: Project,
  edits: Edit[],
  spans: readonly RippleSpan[],
  least = CAPTION_SEEN,
): Edit[] {
  if (!spans.length || !Object.values(p.tracks).some(isCaptionTrack)) return edits;
  const { lanes, patches, gone, film } = readRipple(p, edits);
  // Closing the pause between two captions is about the captions and nothing else.
  if (!lanes.size || (!film && !gone.size)) return edits;
  const { video, audio } = tracksOf(p);
  const tracks = [...video.filter((t) => !isCaptionTrack(t)), ...audio];
  const under = (frame: number): Clip | null => {
    for (const t of tracks) {
      const on = clipAt(p, t.id, frame);
      if (on) return on;
    }
    return null;
  };
  /** Where the first frame of a caption goes, or with `end` the one after its last, and what it lies on. */
  const went = (frame: number, end: boolean): { to: number; on: Clip | null; cut: boolean } => {
    const at = end ? frame - 1 : frame;
    const on = under(at);
    const time = end ? rippledEnd(frame, spans) : rippledFrame(frame, spans);
    // Between two shots there may be music under it, which stays where it is while time goes from over it.
    const stays = on?.type === 'audio' && !patches.has(on.id);
    if (!on || gone.has(on.id) || stays) return { to: time, on, cut: true };
    const now: Clip = { ...on, ...patches.get(on.id) };
    if (now.duration === on.duration && sameClock(on, now))
      return { to: frame + now.start - on.start, on, cut: false };
    if (end && frame === clipEnd(on)) {
      const cut = sameClock(on, now);
      // Of a shot that is parted `now` is the first part, and its end has gone with time as the rest has.
      return { to: cut ? Math.max(time, clipEnd(now)) : clipEnd(now), on, cut };
    }
    if (sameClock(on, now)) {
      const same = sameMedia(p, on, now, at);
      return same === null ? { to: time, on, cut: true } : { to: end ? same + 1 : same, on, cut: false };
    }
    // A shot at another speed has all of its frames still, but for what the rounding makes of them.
    const to = sameMedia(p, on, now, frame) ?? Math.min(Math.max(time, now.start), clipEnd(now));
    return { to, on, cut: false };
  };

  const out = edits.filter((e) => e.op !== 'updateClip' || !lanes.has(p.clips[e.id]?.trackId));
  for (const trackId of lanes) {
    const placed: { was: Clip; start: number; end: number; cut: boolean; retimed: boolean }[] = [];
    for (const was of clipsOnTrack(p, trackId)) {
      if (gone.has(was.id)) continue;
      const from = went(was.start, false);
      const to = went(clipEnd(was), true);
      const on = from.on === to.on ? from.on : null;
      const now = on && patches.get(on.id);
      const retimed = !!on && !!now && !sameClock(on, { ...on, ...now });
      // Where the shots under it have parted it stays with the first of them.
      const most = to.to > from.to || from.cut || to.cut ? to.to : from.to + was.duration;
      const end = Math.max(from.to, retimed ? to.to : Math.min(most, from.to + was.duration));
      placed.push({ was, start: Math.max(0, from.to), end, cut: from.cut || to.cut, retimed });
    }
    placed.sort((a, b) => a.start - b.start || a.was.start - b.was.start);
    placed.forEach(({ was, start, end, cut, retimed }, i) => {
      const next = placed[i + 1];
      const duration = Math.min(end, next && next.start > start ? next.start : Infinity) - start;
      const seen = Math.min(was.duration, Math.round(least * fpsOf(p.settings)));
      if (cut && duration < was.duration && duration < seen) {
        out.push({ op: 'removeClip', id: was.id });
        return;
      }
      const patch: Partial<Clip> = {};
      if (start !== was.start) patch.start = start;
      if (duration !== was.duration) patch.duration = Math.max(1, duration);
      // Where time was taken out from under it, words that are spread by its length would all be spread
      // over what is left, so they are written down first.
      const text = duration !== was.duration && !retimed ? heldWords(was) : was.text;
      if (text?.words && Object.keys(patch).length)
        patch.text = moveWords(text, (at) => went(was.start + at, false).to - start);
      if (Object.keys(patch).length) out.push({ op: 'updateClip', id: was.id, patch });
    });
  }
  return out;
}

/** The captions of `before` that are gone in `after`: those that went with the time that was cut out. */
export function captionsGone(before: Project, after: Project): Clip[] {
  return Object.values(before.clips).filter(
    (c) => !after.clips[c.id] && after.tracks[c.trackId] && isCaptionTrack(before.tracks[c.trackId]),
  );
}
