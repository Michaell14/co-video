/**
 * Lining clips up by their sound: what a screen calls for it.
 *
 * `canLineUp` says at once whether there is anything to line up among the selected clips. `hearLineUp`
 * listens to their files, which takes a while the first time, says how far it is and can be given up at
 * any moment; it changes nothing. `lineUpIn` then moves the clips in one step, on the project as it is by
 * then: what somebody else has changed in the meantime counts, and is not overwritten.
 *
 * What belongs where is found in packages/engine (`audio/align.ts`), and what happens to the clips is
 * worked out in packages/core (`planAlign`). Files of which it is not sure stay where they are, and
 * `lineUpIn` says why. Where there is a likeliest place all the same (`guesses`), a person can look
 * whether it is right.
 */
import {
  applyEdits,
  fpsOf,
  planAlign,
  withLinked,
  type AlignPlan,
  type Clip,
  type Edit,
  type ID,
  type Lined,
  type Project,
  type ReviewStore,
} from '@tandem/core';
import { alignFiles, through, type Aligned, type MediaLibrary } from '@tandem/engine';
import { listed } from '../ui/listed';
import { mayEdit, refusalNotice } from './access';
import { commitEdits, withMarkers } from './follow';
import { unheardSaid, type FileHost } from './unheard';

/** What is needed of the open project. A `Session` is one. */
export interface LineUpHost extends FileHost {
  review: ReviewStore;
  player?: Parameters<typeof commitEdits>[0]['player'];
  thumbs: { library: MediaLibrary };
}

/** What has been heard, for `lineUpIn`. */
export type LineUpHeard = Aligned;

export interface HearLineUpOptions {
  /** Told from 0 to 1 how far it is, and which half of the work it is at. */
  onProgress?: (part: number, doing: 'listening' | 'comparing') => void;
  /** Aborting it ends the call with its reason. What has been listened to by then is not listened to again. */
  signal?: AbortSignal;
}

/** The files with sound of the clips `ids` and of what is linked to them, the longest first. */
function filesOf(p: Project, ids: readonly ID[]): ID[] {
  const files = new Set<ID>();
  for (const id of withLinked(p, ids)) {
    const c: Clip | undefined = p.clips[id];
    if (c?.assetId && (c.type === 'video' || c.type === 'audio') && p.assets[c.assetId]?.hasAudio)
      files.add(c.assetId);
  }
  return [...files].sort((a, b) => p.assets[b].duration - p.assets[a].duration || (a < b ? -1 : 1));
}

/** Why the clips `ids` cannot be lined up by their sound, in a full sentence; null when they can be tried. */
export function canLineUp(s: LineUpHost, ids: readonly ID[]): string | null {
  const meta = s.getMeta();
  if (!mayEdit(meta)) return refusalNotice(meta);
  return filesOf(s.store.get(), ids).length < 2
    ? 'Select clips of two or more recordings of the same thing, for example a camera and a recorder.'
    : null;
}

/** Listen to the files of the clips `ids` and find out which second of one is which second of another. */
export const hearLineUp = (
  s: LineUpHost,
  ids: readonly ID[],
  options: HearLineUpOptions = {},
): Promise<LineUpHeard> => alignFiles(s.thumbs.library, filesOf(s.store.get(), ids), options);

/** The files of which it is not sure where they belong, but which have a likeliest place. */
export const guesses = (heard: LineUpHeard): ID[] =>
  heard.unsure.filter(({ maybe }) => maybe).map(({ id }) => id);

export interface LineUpRequest {
  /** The clips `hearLineUp` was asked for. */
  clips: readonly ID[];
  heard: LineUpHeard;
  /** Let the clips run as fast as the clock of the one that stays, so that they are together to the end. */
  speeds?: boolean;
  /** Link them with one another. It is done unless this is false. */
  link?: boolean;
  /** Files out of `guesses` that are to go to their likeliest place all the same. */
  accept?: readonly ID[];
}

/** What came of it, for whoever asked. */
export interface LinedUp {
  /** Clips have been moved or linked, and the last step to be undone takes that back. */
  done: boolean;
  /** What to say, in full sentences: what was done and what was not, or why nothing was. */
  said: string;
  /**
   * Seconds by which the furthest of them is off at its ends because two clocks run apart; 0 when none
   * is by as much as can be heard. `speeds` puts that right.
   */
  drift: number;
}

/** Seconds of echo from which on two recordings of one voice are heard as two. */
const HEARD = 0.015;

/** The groups with the files in them that somebody has taken the likeliest place for. */
function groupsOf({ groups, unsure }: LineUpHeard, accept: readonly ID[]): Lined[][] {
  const out = groups.map((group) => [...group]);
  const groupOf = (id: ID): Lined[] | undefined => out.find((one) => one.some((file) => file.id === id));
  /** The group of a file, once it has gone to its likeliest place itself if that is asked for. */
  const place = (id: ID): Lined[] => {
    const had = groupOf(id);
    if (had) return had;
    const maybe = accept.includes(id) ? unsure.find((one) => one.id === id)?.maybe : null;
    if (!maybe) {
      const group = [{ id, runs: [{ from: 0, to: Infinity, at: 0, rate: 1 }], uneven: 0, rough: false }];
      out.push(group);
      return group;
    }
    const { beside, ...lined } = maybe;
    const group = place(beside);
    const on = group.find((file) => file.id === beside)!;
    // Its place is told on the clock on which the other lay, and a guess puts that one on another.
    const known = groups.some((one) => one.some((file) => file.id === beside));
    group.push(known ? lined : { ...lined, runs: through(lined.runs, on) });
    return group;
  };
  for (const { id, maybe } of unsure) if (maybe && accept.includes(id)) place(id);
  return out;
}

/** Line the clips up, as one step to undo. */
export function lineUpIn(s: LineUpHost, request: LineUpRequest): LinedUp {
  const not = (said: string): LinedUp => ({ done: false, said, drift: 0 });
  const meta = s.getMeta();
  if (!mayEdit(meta)) return not(refusalNotice(meta));
  const p = s.store.get();
  const { heard, accept = [], speeds, link } = request;
  const groups = groupsOf(heard, accept);
  const ask = { clips: request.clips, groups, speeds, link };
  let plan = planAlign(p, ask);
  let edits: Edit[] = plan.edits;
  let room = 0;
  // Everything makes room for what began before the rest did, unless something locked would be left behind.
  const held = Object.values(p.clips).some((c) => p.tracks[c.trackId]?.locked);
  if (plan.before && !held) {
    room = plan.before;
    // Not as when something is put in, where the music that begins with the film stays: nothing is here.
    const later = (c: Clip): Edit => ({ op: 'updateClip', id: c.id, patch: { start: c.start + room } });
    const gap = { edits: Object.values(p.clips).map(later), spans: [{ from: 0, by: room }] };
    plan = planAlign(applyEdits(p, gap.edits), ask);
    edits = withMarkers(p, gap, plan.edits);
  }
  const words = wordsFor(s, p, plan, request, room);
  if (!plan.edits.length) return not(words);
  commitEdits(s, edits);
  if (s.store.get() === p) return not('The clips could not be lined up.');
  const drift = Math.max(0, ...plan.drift.map(({ seconds }) => seconds));
  return { done: true, said: words, drift: drift >= HEARD ? drift : 0 };
}

/** Seconds as somebody says them who lines things up: `45 ms`, or `6.5 seconds`. */
const lasting = (seconds: number): string => {
  const s = Math.abs(seconds);
  if (s < 0.9995) return `${Math.round(1000 * s)} ms`;
  const long = s.toFixed(1).replace('.0', '');
  return `${long} ${long === '1' ? 'second' : 'seconds'}`;
};

/** A place on the timeline: `1:04`, or `1:02:04`. */
function place(p: Project, frame: number): string {
  const whole = Math.floor(Math.max(0, frame) / fpsOf(p.settings));
  const [h, m, s] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60];
  const two = (n: number): string => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** Whether a file that has no place could be listened to, and was held against the others. */
const wasCompared = ({ why }: Aligned['unsure'][number]): boolean =>
  why !== 'missing' && why !== 'unreadable' && why !== 'silent' && why !== 'short';

/** What was done, and what was not. */
function wordsFor(
  s: LineUpHost,
  p: Project,
  plan: AlignPlan,
  { heard, accept = [] }: LineUpRequest,
  room: number,
): string {
  const file = (id: ID): string => `“${p.assets[id]?.name ?? 'A file that is gone'}”`;
  const clip = (id: ID): string => {
    const c = p.clips[id];
    return c.assetId && p.assets[c.assetId] ? file(c.assetId) : `“${c.name}”`;
  };
  const clips = (ids: readonly ID[]): string => listed([...new Set(ids.map(clip))]);
  const said: string[] = [];
  const { anchors, moved, there, stay, drift, broken } = plan;
  if (moved.length) said.push(`Lined up ${clips(moved)} with ${clips(anchors)}.`);
  if (there.length) said.push(`${clips(there)} ${there.length === 1 ? 'was' : 'were'} in place already.`);
  if (room) said.push(`Everything begins ${lasting(room / fpsOf(p.settings))} later to make room.`);
  else if (plan.before && moved.length)
    said.push(
      `${lasting(plan.before / fpsOf(p.settings))} from before the start of the timeline had to be cut off. Unlock all tracks to make room for them.`,
    );
  const apart = drift.filter(({ seconds }) => seconds >= HEARD).sort((a, b) => b.seconds - a.seconds)[0];
  if (apart)
    said.push(
      `${clip(apart.id)} is up to ${lasting(apart.seconds)} off at its ends, because the devices do not run equally fast.`,
    );
  for (const { id, from, to, seconds } of broken)
    said.push(
      `From ${place(p, from + room)} to ${place(p, to + room)} ${clip(id)} is ${lasting(seconds)} off, because a part of the recording is missing there. Cut it there and line up both halves.`,
    );
  for (const { id, why } of stay) {
    if (why === 'locked') said.push(`${clip(id)} is locked and has not moved.`);
    else if (why === 'speed') said.push(`${clip(id)} plays at another speed and has not moved.`);
    else said.push(`${clip(id)} ends before the timeline begins and has not moved.`);
  }
  const used = new Set([...anchors, ...moved, ...there].map((id) => p.clips[id].assetId));
  for (const group of heard.groups)
    for (const { id, uneven, rough } of group) {
      if (!used.has(id)) continue;
      if (rough) said.push(`${file(id)} is lined up roughly, to about a frame.`);
      else if (uneven)
        said.push(`${file(id)} is up to ${lasting(uneven)} off in places. Its recording has small gaps.`);
    }
  const strange: ID[] = [];
  for (const { id, why } of heard.unsure) {
    if (accept.includes(id)) continue;
    const name = file(id);
    if (why === 'missing' || why === 'unreadable')
      said.push(
        unheardSaid(s, id, why === 'missing' ? 'away' : why, {
          lacks: 'it has not moved',
          comes: 'It has not moved. Try again when the file is here.',
        }),
      );
    else if (why === 'silent') said.push(`There is no sound in ${name} to line it up by.`);
    else if (why === 'short') said.push(`${name} is too short to be found by its sound.`);
    else if (why === 'strange') strange.push(id);
    else if (why === 'twice') said.push(`${name} fits in more than one place, so it has not moved.`);
    else said.push(`Only a part of ${name} is heard in the others, so it has not moved.`);
  }
  const names = listed(strange.map(file));
  // Where the others are not here or have no sound, nothing is known of what is heard in them.
  const alone = !heard.groups.length && heard.unsure.filter(wasCompared).length === 1;
  if (strange.length > 1 && !heard.groups.length)
    said.push(`${names} have not heard the same thing, so nothing has moved.`);
  else if (strange.length)
    said.push(
      alone
        ? `There is nothing else to line ${names} up with.`
        : `What is heard in ${names} is not heard in the others.`,
    );
  return said.join(' ') || 'There is nothing to line up here.';
}
