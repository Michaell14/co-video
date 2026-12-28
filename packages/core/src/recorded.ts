/** A recording of the screen, a camera and sounds on the timeline: its files lie over one another as they were taken. */
import { newId } from './ids';
import { inCorner } from './moves';
import { addAssetToTimeline, nextOrder, type OpResult } from './ops';
import { isRegionFree, tracksOf } from './query';
import { trackFor } from './sequences';
import { applyEdits } from './store';
import { secondsToFrame } from './time';
import type { Asset, Edit, ID, Project } from './types';

/** One file of a recording, that all began at the same moment. */
export interface RecordedAsset {
  kind: 'screen' | 'camera' | 'microphone' | 'computerSound';
  asset: Asset;
}

/**
 * Lay the files of a recording down at `frame`, each on a track that is free there or on a new one, so
 * that nothing is written over. A camera beside a screen lies small in a corner above it. They hang
 * together, so that a cut goes through all of them.
 */
export function placeRecording(p: Project, files: readonly RecordedAsset[], frame: number): OpResult {
  const edits: Edit[] = [];
  const created: ID[] = [];
  let work = p;
  const make = (more: Edit[]): void => {
    edits.push(...more);
    work = applyEdits(work, more);
  };
  const screen = files.find((f) => f.kind === 'screen');
  // The screen first, since the camera goes above it.
  for (const { kind, asset } of [...files].sort((a, b) => +(b === screen) - +(a === screen))) {
    let videoTrackId: ID | undefined;
    if (kind === 'camera' && screen) {
      const under = work.tracks[work.clips[created[0]].trackId].order;
      const end = frame + Math.max(1, secondsToFrame(asset.duration, p.settings));
      const free = tracksOf(work).video.find(
        (t) => t.order > under && !t.locked && !t.hidden && isRegionFree(work, t.id, frame, end),
      );
      const track = free ?? trackFor(work, 'video', nextOrder(work, 'video'));
      if (!free) make([{ op: 'addTrack', track }]);
      videoTrackId = track.id;
    }
    const added = addAssetToTimeline(work, asset, { frame, ...(videoTrackId && { videoTrackId }) });
    make(added.edits);
    created.push(...added.created);
    if (kind === 'camera' && screen) {
      const [id] = added.created;
      make([{ op: 'updateClip', id, patch: inCorner(work, work.clips[id], 'bottom-right') }]);
    }
  }
  if (created.length > 1) {
    const linkId = newId();
    make(created.map((id) => ({ op: 'updateClip', id, patch: { linkId } })));
  }
  return { edits, created };
}
