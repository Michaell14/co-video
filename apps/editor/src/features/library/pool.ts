/** A selection of files in the media pool, and taking it to the timeline. */
import {
  addAssetToTimeline,
  addTrack,
  applyEdits,
  clipEnd,
  everyClip,
  everySequence,
  findFreeTrack,
  isRegionFree,
  MAIN,
  memoByRef,
  type AddAssetOptions,
  type Asset,
  type Clip,
  type Edit,
  type ID,
  type OpResult,
  type Project,
  type TrackKind,
} from '@tandem/core';
import { openGapAt, type RippleSpan } from '../../state/edits';
import type { Load } from '../timeline/landing';
import { namesTold, timelineName } from '../../state/sequences';

/**
 * The assets that some clip among `clips` uses: as its media, or as the LUT of its grade. Those
 * are the two things a file of the pool can be to a project.
 */
export function assetsUsedBy(clips: Iterable<Clip>): Set<ID> {
  const used = new Set<ID>();
  for (const clip of clips) {
    if (clip.assetId) used.add(clip.assetId);
    if (clip.grade?.lutId) used.add(clip.grade.lutId);
  }
  return used;
}

/** The assets the clips of one timeline use, found once for each state of its clips. */
const usedOn = memoByRef((clips: Project['clips']) => assetsUsedBy(Object.values(clips)));

/**
 * Whether some clip of the project uses the file: on the main timeline or inside any compound
 * clip, whichever of them `p` shows. However many cards ask, a timeline is gone through once for
 * each state of its clips.
 */
export function assetUsed(p: Project, id: ID): boolean {
  for (const s of Object.values(everySequence(p))) if (usedOn(s.clips).has(id)) return true;
  return false;
}

/**
 * The files of the pool that no clip uses, oldest first. A clip counts wherever it is: on the main
 * timeline or inside a compound clip, whichever of them `p` shows, on a track that is locked,
 * hidden or muted, and among the clips whose track is gone for the moment (`lost`:
 * `ProjectStore.hiddenClips`). Those are not in the project as it shows, but an undo of the
 * track's removal brings them back, and they want their files then.
 */
export function unusedAssets(p: Project, lost: readonly Clip[] = []): Asset[] {
  const used = assetsUsedBy([...everyClip(p), ...lost]);
  return Object.values(p.assets)
    .filter((asset) => !used.has(asset.id))
    .sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name));
}

/**
 * The edits that take files out of the project, with the clips that show them and the grades that
 * use them as a LUT: on the main timeline and inside every compound clip, whichever of them `p`
 * shows. A file is gone for all of them at once, and a clip left without its file plays nothing.
 */
export function removalEdits(p: Project, ids: readonly ID[]): Edit[] {
  const gone = new Set(ids);
  const edits: Edit[] = [];
  for (const c of everyClip(p)) {
    if (c.assetId && gone.has(c.assetId)) edits.push({ op: 'removeClip', id: c.id });
    else if (c.grade?.lutId && gone.has(c.grade.lutId))
      edits.push({ op: 'updateClip', id: c.id, patch: { grade: { ...c.grade, lutId: null } } });
  }
  for (const id of ids) if (p.assets[id]) edits.push({ op: 'removeAsset', id });
  return edits;
}

/**
 * What is said once `removalEdits` has taken files out: that something of timelines the person is
 * not looking at went with them, and of which. Null when only the open timeline lost something,
 * which is there to be seen, or none did.
 */
export function removalNotice(p: Project, ids: readonly ID[]): string | null {
  const gone = ids.filter((id) => p.assets[id]);
  let clips = false;
  let here = false;
  const elsewhere: string[] = [];
  // The main timeline first, and the compound clips after it in the order they were made.
  const all = Object.values(everySequence(p)).sort(
    (a, b) => Number(b.id === MAIN) - Number(a.id === MAIN) || a.createdAt - b.createdAt,
  );
  for (const s of all) {
    const used = usedOn(s.clips);
    if (!gone.some((id) => used.has(id))) continue;
    clips ||= Object.values(s.clips).some((c) => c.assetId && gone.includes(c.assetId));
    if (s.id === p.seq) here = true;
    else elsewhere.push(timelineName(p, s.id));
  }
  if (!elsewhere.length) return null;
  const files = gone.length === 1 ? p.assets[gone[0]].name : `${gone.length} files`;
  const also = here ? ', also' : '';
  const names = namesTold(elsewhere);
  return clips
    ? `Removed ${files} and ${gone.length === 1 ? 'its' : 'their'} clips${also} in ${names}.`
    : `Removed ${files}${also} from the grades in ${names}.`;
}

/** How a press on a card changes the selection: it alone, added to or taken from it, or a run up to it. */
export type PickMode = 'only' | 'toggle' | 'range';

/**
 * The selection after a press on `id`, in the order the files were picked: that is the order they
 * are laid out on the timeline in. A plain press selects the file alone, one with Ctrl or ⌘ adds
 * it or takes it out, and one with Shift selects every file from `anchor` (the file pressed last
 * without Shift) to it, in the order the pool shows them, `shown`.
 */
export function picked(shown: ID[], selection: ID[], anchor: ID | null, id: ID, how: PickMode): ID[] {
  if (how === 'toggle')
    return selection.includes(id) ? selection.filter((s) => s !== id) : [...selection, id];
  const to = shown.indexOf(id);
  const from = anchor === null ? -1 : shown.indexOf(anchor);
  if (how === 'only' || to < 0 || from < 0) return [id];
  return from <= to ? shown.slice(from, to + 1) : shown.slice(to, from + 1).reverse();
}

/**
 * The clip a file from the pool would take the place of when the person asks to replace 'the
 * selected clip': the one clip that is selected. A picture selected together with what is linked
 * to it is one clip to the person, and it is the picture that is replaced: its sound from the same
 * file goes with it (see `replaceEdits`). Null when nothing is selected, or more than that.
 */
export function replaceTarget(p: Project, selection: readonly ID[]): ID | null {
  const clips = selection.flatMap((id) => (p.clips[id] ? [p.clips[id]] : []));
  if (clips.length < 2) return clips[0]?.id ?? null;
  const { linkId } = clips[0];
  if (!linkId || clips.some((c) => c.linkId !== linkId)) return null;
  const pictures = clips.filter((c) => c.type !== 'audio');
  return pictures.length === 1 ? pictures[0].id : null;
}

/** Clips placed on the timeline, and the stretch of time an insert put into the sequence for them. */
export interface Placed extends OpResult {
  spans: RippleSpan[];
}

/** The files as clips from `target.frame`, each starting where the one before it ends. */
function endToEnd(on: Project, assets: Asset[], target: AddAssetOptions): OpResult & { clips: Clip[] } {
  const edits: Edit[] = [];
  const clips: Clip[] = [];
  let frame = target.frame;
  for (const asset of assets) {
    const r = addAssetToTimeline(on, asset, { ...target, frame });
    on = applyEdits(on, r.edits);
    edits.push(...r.edits);
    for (const id of r.created) {
      clips.push(on.clips[id]);
      frame = Math.max(frame, clipEnd(on.clips[id]));
    }
  }
  return { edits, created: clips.map((c) => c.id), clips };
}

/**
 * Several files on the timeline one after another from `target.frame`: each starts where the one
 * before it ends. Nothing that is there is replaced. Their pictures go to one track that is free
 * for the whole stretch of them, and so do their sounds: the track `target` names where it has that
 * room, else the first that has, else a new one. A track that is free for the first file alone is
 * not enough: the files after it would be laid over what stands further along it. With `insert`,
 * what is there from that frame on moves later by their length together and makes room for them.
 * LUTs are not clips and are passed over.
 */
export function placeAssets(p: Project, assets: Asset[], target: AddAssetOptions, insert = false): Placed {
  const media = assets.filter((a) => a.kind !== 'lut');
  const frame = Math.max(0, Math.round(target.frame));
  // Where each clip comes to lie does not depend on its track, so the files are laid out twice:
  // once to measure them, and then on the tracks that have room for what was measured.
  const measured = endToEnd(p, media, { ...target, frame, videoTrackId: null, audioTrackId: null }).clips;
  if (!measured.length) return { edits: [], created: [], spans: [] };
  const room = insert
    ? openGapAt(p, frame, Math.max(...measured.map(clipEnd)) - frame)
    : { edits: [], spans: [] };
  const edits = [...room.edits];
  let on = applyEdits(p, edits);
  const trackFor = (kind: TrackKind, named: ID | null | undefined): ID | undefined => {
    const run = measured.filter((c) => (c.type === 'audio') === (kind === 'audio'));
    if (!run.length) return undefined;
    const from = Math.min(...run.map((c) => c.start));
    const to = Math.max(...run.map(clipEnd));
    const wanted = named ? on.tracks[named] : undefined;
    if (wanted?.kind === kind && !wanted.locked && isRegionFree(on, wanted.id, from, to)) return wanted.id;
    const free = findFreeTrack(on, kind, from, to);
    if (free) return free.id;
    const made = addTrack(on, kind);
    edits.push(...made.edits);
    on = applyEdits(on, made.edits);
    return made.trackId;
  };
  const videoTrackId = trackFor('video', target.videoTrackId);
  const audioTrackId = trackFor('audio', target.audioTrackId);
  const placed = endToEnd(on, media, { ...target, frame, videoTrackId, audioTrackId });
  return { edits: [...edits, ...placed.edits], created: placed.created, spans: room.spans };
}

/** How many frames of the timeline what an operation has placed takes. */
export function lengthOf({ edits }: OpResult): number {
  const clips = edits.flatMap((e) => (e.op === 'addClip' ? [e.clip] : []));
  return Math.max(1, Math.max(...clips.map(clipEnd)) - Math.min(...clips.map((c) => c.start)));
}

/**
 * What a drag from the pool takes to the timeline: `first`, or the stretch of it that `marked`
 * names, and after it the other files the card carried, `rest`, one after another in the order they
 * were picked. They stay on the tracks of the first where those have room for them, and replace
 * nothing (see `placeAssets`): what is dropped takes the place of what is under it, and that is no
 * more than the first file covers.
 */
export function filesLoad(
  p: Project,
  first: Asset,
  rest: Asset[],
  marked: Pick<AddAssetOptions, 'sourceIn' | 'sourceOut'> = {},
): Load {
  const { sourceIn, sourceOut } = marked;
  const place: Load['place'] = (on, at) => {
    const head = addAssetToTimeline(on, first, { ...at, sourceIn, sourceOut });
    if (!rest.length) return head;
    const made = applyEdits(on, head.edits);
    const clips = head.created.map((id) => made.clips[id]);
    const tail = placeAssets(made, rest, {
      frame: Math.max(at.frame, ...clips.map(clipEnd)),
      videoTrackId: clips.find((c) => c.type !== 'audio')?.trackId,
      audioTrackId: clips.find((c) => c.type === 'audio')?.trackId,
    });
    return { edits: [...head.edits, ...tail.edits], created: [...head.created, ...tail.created] };
  };
  const nowhere = { frame: 0, videoTrackId: null, audioTrackId: null };
  const head = lengthOf(addAssetToTimeline(p, first, { ...nowhere, sourceIn, sourceOut }));
  const tail = rest.length ? endToEnd(p, rest, nowhere).clips : [];
  return {
    first: head,
    length: head + Math.max(0, ...tail.map(clipEnd)),
    picture: first.kind === 'image' || (first.kind === 'video' && first.hasVideo),
    sound: first.kind === 'audio' || (first.kind === 'video' && first.hasAudio),
    place,
  };
}
