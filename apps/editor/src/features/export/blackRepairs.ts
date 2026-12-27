/**
 * The edits that take away what `findBlack` found, each to be committed as one step. Nothing is planned
 * here that would change what the film shows: a hole is closed by pulling up what comes after it, and
 * the end is brought to the last picture by shortening the sound. Where that cannot be done, the reason
 * is given in place of the edits.
 */
import {
  applyEdits,
  clipEnd,
  retime,
  rippleCloseStretch,
  secondsToFrames,
  trackLabel,
  withLinked,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import { isCaptionTrack, type Rippled } from '../../state/edits';
import type { Black } from './black';

/** Seconds: how long the sound takes to go when it is ended with the picture, where there is room for it. */
const FADE = 2;

const nameOf = (p: Project, trackId: ID): string => {
  const track = p.tracks[trackId];
  return track.name || trackLabel(p, track);
};

/** Without the captions that go along by themselves (see `withCaptions`), and are no picture that fills a hole. */
function withoutCaptions(p: Project): Project {
  const along = (c: Clip): boolean => isCaptionTrack(p.tracks[c.trackId]) && !p.tracks[c.trackId].locked;
  return { ...p, clips: Object.fromEntries(Object.entries(p.clips).filter(([, c]) => !along(c))) };
}

/** Close a hole: what comes after it moves up. */
export function closeBlack(p: Project, black: Pick<Black, 'start' | 'end'>): Rippled {
  const { start, end } = black;
  const r = rippleCloseStretch(withoutCaptions(p), start, end);
  return { ...r, spans: r.edits.length ? [{ from: start, by: start - end }] : [] };
}

/**
 * Close every hole of `blacks` that can be closed by itself. They are closed from the last to the
 * first, so that those still to come are where they were found.
 */
export function closeAllBlack(p: Project, blacks: readonly Black[]): Rippled & { closed: number } {
  const edits = new Map<ID, Edit>();
  const spans: Rippled['spans'] = [];
  let q = p;
  for (const black of [...blacks].sort((a, b) => b.start - a.start)) {
    if (black.cause.kind !== 'gap') continue;
    const r = closeBlack(q, black);
    if (!r.edits.length) continue;
    q = applyEdits(q, r.edits);
    // A clip after two holes is moved twice, and is where the second move has taken it.
    for (const e of r.edits) if (e.op === 'updateClip') edits.set(e.id, e);
    spans.push(...r.spans);
  }
  return { edits: [...edits.values()], refused: null, spans, closed: spans.length };
}

/** Show a track that is hidden. */
export const showEdits = (trackId: ID): Edit[] => [
  { op: 'updateTrack', id: trackId, patch: { hidden: false } },
];

/** Clips that are there and switched off are switched on, with what is linked to them. */
export function enableEdits(p: Project, clipIds: ID[]): { edits: Edit[]; refused: string | null } {
  const ids = withLinked(p, clipIds).filter((id) => p.clips[id] && !p.clips[id].enabled);
  const locked = ids.map((id) => p.clips[id].trackId).find((id) => p.tracks[id]?.locked);
  if (locked)
    return {
      edits: [],
      refused: `Unlock ${nameOf(p, locked)} to enable ${clipIds.length > 1 ? 'these clips' : 'this clip'}.`,
    };
  return { edits: ids.map((id) => ({ op: 'updateClip', id, patch: { enabled: true } })), refused: null };
}

/**
 * End the sound with the picture, at `frame`: what sounds across it is cut there and fades out, unless
 * it had a fade already. No edits where that would not end the film there, because something lies
 * wholly behind it, or on a locked track.
 */
export function endAt(p: Project, frame: number): Edit[] {
  const over = Object.values(p.clips).filter((c) => clipEnd(c) > frame);
  if (!over.length || over.some((c) => c.type !== 'audio' || c.start >= frame || p.tracks[c.trackId]?.locked))
    return [];
  return over.map((c) => {
    const patch = retime(c, c.start, frame, p);
    if (!c.fadeOut) {
      const room = Math.min(clipEnd(c) - frame, Math.floor((frame - c.start) / 2));
      const fade = Math.min(Math.round(secondsToFrames(FADE, p.settings)), room);
      if (fade > 0) patch.fadeOut = fade;
    }
    return { op: 'updateClip', id: c.id, patch };
  });
}
