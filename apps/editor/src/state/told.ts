/**
 * What a person is told of the news of others (`News`), with the way to what it is about.
 */
import {
  calledIn,
  calledTrack,
  clipEnd,
  closedOff,
  everySequence,
  findClip,
  MAIN,
  viewOf,
  type Clip,
  type ID,
  type PresenceNews,
  type Project,
} from '@tandem/core';
import { topAfter } from '../features/timeline/keptScroll';
import { enterSequence, leaveSequence, type SequenceHost } from './sequences';
import { useUI } from './ui';
import { getTimelineWidth, revealedScroll } from './view';

export interface Notice {
  text: string;
  action?: { label: string; run: () => void };
}

/** The clips that lie on another track in `now` than in `was`, on whichever timeline each of them is. */
export function trackChanges(was: Project, now: Project): ID[] {
  const before = everySequence(was);
  return Object.entries(everySequence(now)).flatMap(([seq, { clips }]) => {
    const old = Object.hasOwn(before, seq) ? before[seq].clips : {};
    return old === clips
      ? []
      : Object.values(clips)
          .filter((c) => Object.hasOwn(old, c.id) && old[c.id].trackId !== c.trackId)
          .map((c) => c.id);
  });
}

/**
 * Go to `ids` wherever they are and select them: into the compound clip they lie in or out of the
 * one that is open, with the playhead on the first of them. False when none of them is there.
 */
export function showClips(host: SequenceHost, ids: readonly ID[]): boolean {
  const ui = useUI.getState;
  const at = ids.map((id) => findClip(host.store.get(), id)).find((found) => found !== null);
  if (!at) return false;
  // Going somewhere of one's own accord ends following someone else around.
  if (ui().following !== null) ui().set({ following: null });
  if (at.seq === MAIN) leaveSequence(host, ui().seqPath.length);
  else if (host.store.get().seq !== at.seq) enterSequence(host, at.seq);

  const p = host.store.get();
  const there = ids.flatMap((id) => (Object.hasOwn(p.clips, id) ? [p.clips[id]] : []));
  ui().select(there.map((c) => c.id));
  const first = there.reduce((a, b) => (b.start < a.start ? b : a));
  const frame = host.player?.getFrame() ?? 0;
  if (frame < first.start || frame >= clipEnd(first)) host.player?.seek(first.start);
  ui().set({ scrollX: revealedScroll(ui(), first.start, getTimelineWidth()) });
  // The track it lies on may be out of view, or have been added for it only now.
  requestAnimationFrame(() => {
    const body = document.querySelector('.tl__body');
    // The track and not the clip, which has no element where it is seen from far away.
    const el = body?.querySelector(`.lane[data-track="${CSS.escape(first.trackId)}"]`);
    if (body && el)
      body.scrollTop = topAfter(body.scrollTop, body.getBoundingClientRect(), el.getBoundingClientRect());
  });
  return true;
}

/** What became of clips that had landed on others: which one it is, and where it is now. */
function movedNotice(p: Project, clips: readonly { clip: Clip; seq: ID }[]): string {
  const [{ clip, seq }] = clips;
  if (clips.length > 1) return `${clips.length} clips that landed on others were moved to free tracks.`;
  const there = viewOf(p, seq);
  const track = there.tracks[clip.trackId];
  const to = track ? calledTrack(there, track) : 'a free track';
  return `“${calledIn(p, clip)}” landed on another clip and was moved to ${to}.`;
}

/**
 * The words for a piece of news: `who` told it, or null for this person's own. Null when there is
 * nothing to say of it any more, or nothing this person has to do with: only somebody who edits
 * is told of a clip that has changed its track.
 */
export function noticeOf(host: SequenceHost, who: string | null, item: PresenceNews): Notice | null {
  if ('ids' in item) {
    // Who took something away is said with what it was, where it is missed: see `watchTaken`.
    if (item.kind === 'took' || !host.canEdit) return null;
    const p = host.store.get();
    const clips = item.ids.flatMap((id) => findClip(p, id) ?? []);
    if (!clips.length) return null;
    return {
      text: movedNotice(p, clips),
      action: { label: 'Show', run: () => void showClips(host, item.ids) },
    };
  }
  if (who === null) return null;
  if (item.kind === 'replaced')
    return {
      text: `${closedOff(who)} replaced everything in this project with the project file “${item.name}”.`,
    };
  return {
    text: `${closedOff(who)} restored “${item.name}”. The project as it was before is kept as a version.`,
    action: { label: 'Versions', run: () => useUI.getState().set({ dialog: 'versions' }) },
  };
}
