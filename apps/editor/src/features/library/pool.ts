/** A selection of files in the media pool, and taking it to the timeline. */
import {
  addAssetToTimeline,
  addTrack,
  applyEdits,
  clipEnd,
  everyClip,
  everySequence,
  findFreeTrack,
  freeForFilmSound,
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
import { soundTrackFor } from '../../state/soundAlone';
import type { PoolSort } from '../../state/ui';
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

let known: { of: object; ids: ReadonlySet<ID> } | null = null;

/** All files that `assetUsed` is true of. The same set until it holds others. */
export function assetsInUse(p: Project): ReadonlySet<ID> {
  const all = everySequence(p);
  if (known?.of === all) return known.ids;
  const ids = new Set<ID>();
  for (const s of Object.values(all)) for (const id of usedOn(s.clips)) ids.add(id);
  const before = known?.ids;
  const same = before && before.size === ids.size && [...ids].every((id) => before.has(id));
  known = { of: all, ids: same ? before : ids };
  return known.ids;
}

/** Names as people sort them: "Clip 2" before "Clip 10", and capitals not apart from the rest. */
export const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** What comes first in the pool for each way of sorting it. What is equal in that is in the order it came in. */
const SORTED: Record<PoolSort, (a: Asset, b: Asset) => number> = {
  added: () => 0,
  name: (a, b) => byName.compare(a.name, b.name),
  length: (a, b) => b.duration - a.duration,
  // The first shot first, as they were taken. What has no date comes after all that have one.
  date: (a, b) => (a.recordedAt ?? Infinity) - (b.recordedAt ?? Infinity) || 0,
};

/**
 * Files in the order the pool lists them: the newest import on top and its files in the order they
 * were chosen in, or by name, the longest first, or by date.
 */
export function sorted(assets: readonly Asset[], by: PoolSort = 'added'): Asset[] {
  return [...assets].sort(
    (a, b) => SORTED[by](a, b) || b.createdAt - a.createdAt || a.name.localeCompare(b.name),
  );
}

/**
 * Files in the order they came into the project: one import after another, and the files of each in
 * the order they were chosen in, which is the one the pool shows them in.
 */
export function asTheyCame(assets: readonly Asset[]): Asset[] {
  const imports: Asset[][] = [];
  for (const a of sorted(assets)) {
    const last = imports.at(-1);
    if (last && last[last.length - 1].createdAt - a.createdAt === 1) last.push(a);
    else imports.push([a]);
  }
  return imports.reverse().flat();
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
  const files = gone.length === 1 ? `“${p.assets[gone[0]].name}”` : `${gone.length} files`;
  const also = here ? ', also' : '';
  const names = namesTold(elsewhere);
  return clips
    ? `Removed ${files} and ${gone.length === 1 ? 'its' : 'their'} clips${also} in ${names}.`
    : `Removed ${files}${also} from the grades in ${names}.`;
}

/** How a press on a card changes the selection: it alone, added to or taken from it, or a run up to it. */
export type PickMode = 'only' | 'toggle' | 'range';

/**
 * The selection after a press on `id`. A plain press selects the file alone, one with Ctrl or ⌘
 * adds it or takes it out, and one with Shift selects every file from `anchor` (the file pressed
 * last without Shift) to it, as the pool shows them, `shown`. In what order they were picked does
 * not count: they go to the timeline in the order they are shown in.
 */
export function picked(shown: ID[], selection: ID[], anchor: ID | null, id: ID, how: PickMode): ID[] {
  if (how === 'toggle')
    return selection.includes(id) ? selection.filter((s) => s !== id) : [...selection, id];
  const to = shown.indexOf(id);
  const from = anchor === null ? -1 : shown.indexOf(anchor);
  if (how === 'only' || to < 0 || from < 0) return [id];
  return shown.slice(Math.min(from, to), Math.max(from, to) + 1);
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

/** Whether a file puts nothing but sound on the timeline, all of it or the half that `only` asks for. */
export const soundAlone = (asset: Asset, only?: 'video' | 'audio'): boolean =>
  asset.kind === 'audio' || (asset.kind === 'video' && (only === 'audio' || !asset.hasVideo));

/** Where the two rows that several files make begin: the pictures with their own sound, and the sound files. */
interface Rows {
  picture: number;
  sound: number;
}

/** The tracks of those rows: the pictures, the sound that comes with them, and the sound files. */
interface RowTracks {
  video?: ID | null;
  audio?: ID | null;
  sound?: ID | null;
}

/**
 * The files as clips in two rows, in each of them one after another: the pictures end to end, and
 * the sound files under them.
 */
function inRows(
  on: Project,
  assets: readonly Asset[],
  from: Rows,
  tracks: RowTracks,
): OpResult & { pictures: Clip[]; sounds: Clip[] } {
  const edits: Edit[] = [];
  const created: ID[] = [];
  const rows = { picture: [] as Clip[], sound: [] as Clip[] };
  const next = { ...from };
  for (const asset of assets) {
    const row = soundAlone(asset) ? 'sound' : 'picture';
    const r = addAssetToTimeline(on, asset, {
      frame: next[row],
      videoTrackId: tracks.video,
      audioTrackId: row === 'sound' ? tracks.sound : tracks.audio,
    });
    on = applyEdits(on, r.edits);
    edits.push(...r.edits);
    created.push(...r.created);
    for (const id of r.created) {
      rows[row].push(on.clips[id]);
      next[row] = Math.max(next[row], clipEnd(on.clips[id]));
    }
  }
  return { edits, created, pictures: rows.picture, sounds: rows.sound };
}

const media = (assets: readonly Asset[]): Asset[] => assets.filter((a) => a.kind !== 'lut');

/** The frame at which the last of the files would end, laid in rows from there. */
function rowsEnd(p: Project, assets: readonly Asset[], from: Rows): number {
  const { pictures, sounds } = inRows(p, assets, from, {});
  return Math.max(0, ...[...pictures, ...sounds].map(clipEnd));
}

/**
 * Lay files down in their rows. Nothing that is there is replaced: each row goes to one track that
 * is free for the whole stretch of it, the one `named` where it has that room, else the first that
 * has, else a new one. A track that is free for the first file alone is not enough: the files after
 * it would be laid over what stands further along it.
 */
function layRows(on: Project, assets: readonly Asset[], from: Rows, named: RowTracks): OpResult {
  // Where each clip comes to lie does not depend on its track, so the files are laid out twice:
  // once to measure them, and then on the tracks that have room for what was measured.
  const { pictures, sounds } = inRows(on, assets, from, {});
  const edits: Edit[] = [];
  const trackFor = (run: Clip[], wish: ID | null | undefined): ID | undefined => {
    if (!run.length) return undefined;
    const kind: TrackKind = run[0].type === 'audio' ? 'audio' : 'video';
    const start = Math.min(...run.map((c) => c.start));
    const end = Math.max(...run.map(clipEnd));
    const wished = wish ? on.tracks[wish] : null;
    if (wished?.kind === kind && !wished.locked && isRegionFree(on, wished.id, start, end)) return wished.id;
    const free = kind === 'video' ? findFreeTrack(on, kind, start, end) : freeForFilmSound(on, start, end);
    if (free) return free.id;
    const made = addTrack(on, kind);
    edits.push(...made.edits);
    on = applyEdits(on, made.edits);
    return made.trackId;
  };
  /** The sound files stay off the track of the film's own sound, unless it is the one that is named. */
  const soundRow = (run: Clip[], wish: ID | undefined, not: ID | undefined): ID | undefined => {
    if (!run.length) return undefined;
    const [start, end] = [Math.min(...run.map((c) => c.start)), Math.max(...run.map(clipEnd))];
    const track = wish === undefined ? undefined : on.tracks[wish];
    if (track?.kind === 'audio' && !track.locked && wish !== not && isRegionFree(on, track.id, start, end))
      return track.id;
    const found = soundTrackFor(on, [[start, end]], { after: wish, not: new Set(not ? [not] : []) });
    edits.push(...found.made);
    on = applyEdits(on, found.made);
    return found.trackId;
  };
  const video = trackFor(
    pictures.filter((c) => c.type !== 'audio'),
    named.video,
  );
  const audio = trackFor(
    pictures.filter((c) => c.type === 'audio'),
    named.audio,
  );
  const sound = soundRow(sounds, named.sound ?? undefined, audio);
  const laid = inRows(on, assets, from, { video, audio, sound });
  return { edits: [...edits, ...laid.edits], created: laid.created };
}

/**
 * Several files on the timeline from `target.frame`: the pictures one after another, each starting
 * where the one before it ends, and the sound files under them, one after another from the same
 * start. They replace nothing (see `layRows`). With `insert`, what is there from that frame on
 * moves later by as much as they take together and makes room for them on the tracks named
 * in `target`. LUTs are not clips and are passed over.
 */
export function placeAssets(
  p: Project,
  assets: readonly Asset[],
  target: Pick<AddAssetOptions, 'frame' | 'videoTrackId' | 'audioTrackId'>,
  insert = false,
): Placed {
  const files = media(assets);
  const frame = Math.max(0, Math.round(target.frame));
  if (!files.length) return { edits: [], created: [], spans: [] };
  const from = { picture: frame, sound: frame };
  const { videoTrackId: video, audioTrackId: audio } = target;
  const onto = [video, audio].flatMap((id) => id ?? []);
  const room = insert ? openGapAt(p, frame, rowsEnd(p, files, from) - frame, onto) : { edits: [], spans: [] };
  const laid = layRows(applyEdits(p, room.edits), files, from, { video, audio, sound: audio });
  return { edits: [...room.edits, ...laid.edits], created: laid.created, spans: room.spans };
}

/** How many frames of the timeline what an operation has placed takes. */
export function lengthOf({ edits }: OpResult): number {
  const clips = edits.flatMap((e) => (e.op === 'addClip' ? [e.clip] : []));
  return Math.max(1, Math.max(...clips.map(clipEnd)) - Math.min(...clips.map((c) => c.start)));
}

/**
 * What a drag from the pool takes to the timeline: `first`, or the stretch of it that `marked`
 * names, and the other files the card carried, `rest`, in the order the pool shows them. Those of
 * its kind follow it one after another on its tracks, where these have room for them, and the
 * others lie in a row of their own from the same start: pictures end to end, sound files under them
 * (see `placeAssets`). They replace nothing: what is dropped takes the place of what is under it,
 * and that is no more than the first file covers.
 */
export function filesLoad(
  p: Project,
  first: Asset,
  rest: Asset[],
  marked: Pick<AddAssetOptions, 'sourceIn' | 'sourceOut'> = {},
): Load {
  const { sourceIn, sourceOut } = marked;
  const files = media(rest);
  const alone = soundAlone(first);
  /** Where the rows of the others begin, when the first file lies over `start`…`end`. */
  const from = (start: number, end: number): Rows =>
    alone ? { picture: start, sound: end } : { picture: end, sound: start };
  const place: Load['place'] = (on, at) => {
    if (alone && !at.audioTrackId) {
      const to = soundTrackFor(on, [[at.frame, at.frame + long]]);
      const { edits, created } = place(applyEdits(on, to.made), { ...at, audioTrackId: to.trackId });
      return { edits: [...to.made, ...edits], created };
    }
    const head = addAssetToTimeline(on, first, { ...at, sourceIn, sourceOut });
    if (!files.length) return head;
    const made = applyEdits(on, head.edits);
    const clips = head.created.map((id) => made.clips[id]);
    const track = (sound: boolean) => clips.find((c) => (c.type === 'audio') === sound)?.trackId;
    const tail = layRows(made, files, from(at.frame, Math.max(at.frame, ...clips.map(clipEnd))), {
      video: track(false),
      audio: alone ? undefined : track(true),
      sound: alone ? track(true) : undefined,
    });
    return { edits: [...head.edits, ...tail.edits], created: [...head.created, ...tail.created] };
  };
  const nowhere = { frame: 0, videoTrackId: null, audioTrackId: null };
  const long = lengthOf(addAssetToTimeline(p, first, { ...nowhere, sourceIn, sourceOut }));
  return {
    first: long,
    length: Math.max(long, rowsEnd(p, files, from(0, long))),
    picture: first.kind === 'image' || (first.kind === 'video' && first.hasVideo),
    sound: first.kind === 'audio' || (first.kind === 'video' && first.hasAudio),
    alone: alone && files.every((a) => soundAlone(a)),
    place,
  };
}
