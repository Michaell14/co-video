/**
 * The beats of songs on the timeline, and cutting to them. `planToBeat` moves the cuts between clips
 * onto beats. The music stays where it is, and every cut that is moved takes along what comes after it on
 * its track, and what lies over it.
 */
import { countedBeats } from './beats';
import { retime } from './ops';
import { separateClips } from './overlaps';
import { audibleTracks, clipEnd, clipsOnTrack, frameOfMedia, handles, linkedIds, trackLabel } from './query';
import { mediaExtent } from './sequences';
import { applyEdits } from './store';
import type { Beats, Clip, Edit, ID, Project } from './types';

/** A beat on the timeline. */
export interface BeatAt {
  frame: number;
  /** It begins a bar. */
  one: boolean;
}

const beatsOfClip = (p: Project, c: Clip): Beats | null => {
  const beats = c.assetId && !c.freeze ? p.assets[c.assetId]?.beats : undefined;
  return beats?.at.length ? beats : null;
};

/** The beats of the song in a clip, at the frames of the timeline at which they are heard, with their number in the file. */
function heardIn(p: Project, c: Clip): (BeatAt & { number: number })[] {
  const beats = beatsOfClip(p, c);
  if (!beats) return [];
  const ones = new Set(beats.ones);
  const out: (BeatAt & { number: number })[] = [];
  beats.at.forEach((ms, number) => {
    const u = frameOfMedia(c, ms / 1000, p);
    const frame = Math.round(c.start + (c.reverse ? c.duration - u : u));
    if (frame >= c.start && frame < clipEnd(c)) out.push({ frame, one: ones.has(number), number });
  });
  return c.reverse ? out.reverse() : out;
}

/** The beats of the song in a clip, as the timeline shows them and cuts snap to them. */
export const clipBeats = (p: Project, clip: Clip): BeatAt[] =>
  heardIn(p, clip).map(({ frame, one }) => ({ frame, one }));

/** The clips whose beats are cut to between two frames: those that are heard, and of two at once the longer. */
export function songsUnder(p: Project, from: number, to: number, not: ReadonlySet<ID> = new Set()): Clip[] {
  const heard = audibleTracks(p);
  const shared = (c: Clip): number => Math.min(to, clipEnd(c)) - Math.max(from, c.start);
  const songs = Object.values(p.clips).filter(
    (c) =>
      c.type === 'audio' &&
      c.enabled &&
      !not.has(c.id) &&
      heard.has(c.trackId) &&
      shared(c) > 0 &&
      beatsOfClip(p, c),
  );
  songs.sort((a, b) => shared(b) - shared(a) || a.start - b.start || (a.id < b.id ? -1 : 1));
  const out: Clip[] = [];
  for (const c of songs) if (out.every((o) => o.start >= clipEnd(c) || clipEnd(o) <= c.start)) out.push(c);
  return out.sort((a, b) => a.start - b.start);
}

// ─────────────────────────────────────────────────────────── cut to the beat ──

export interface BeatRequest {
  /** The clips whose ends are to come on beats. Sounds linked to them go along. */
  clips: readonly ID[];
  /** How many beats each clip is to last, or `nearest` for moving every cut as little as can be. */
  every: number | 'nearest';
}

export interface BeatPlan {
  edits: Edit[];
  /** What was put in and taken out of the time of the track, one after the other, as a ripple says it. */
  spans: { from: number; by: number }[];
  /** The clips that end on a beat now, on one that was asked for. */
  cut: ID[];
  /** The clips whose files are too short for that, which end on a beat before it. */
  early: ID[];
  /** The clips that are as long as they were: no beat is near, or none in reach of what the file has. */
  left: ID[];
  /** Why nothing can be done, in words for whoever asked; null where something can be. */
  refused: string | null;
}

/** Said where all is well but that nobody has had the beats of the music marked, or there is none. */
export const NO_BEATS_UNDER =
  'No beats are marked in the music under these clips. Mark the beats of the song first.';

/** A partner that ends this much away from its picture, in seconds, is not of the same cut. */
const TOGETHER = 2;

/**
 * Move the ends of the clips onto beats of the songs that are heard under them. They stay in their
 * order and begin where the first of them does. Clips of a still picture get any length, those of a
 * film no more than its file has. `leave` are tracks that go by rules of their own, those of captions.
 */
export function planToBeat(p: Project, request: BeatRequest, leave: ReadonlySet<ID> = new Set()): BeatPlan {
  const none = (refused: string | null): BeatPlan => ({
    edits: [],
    spans: [],
    cut: [],
    early: [],
    left: [],
    refused,
  });
  const asked = request.clips.map((id) => p.clips[id]).filter((c) => !!c && c.type !== 'audio');
  if (!asked.length) return none('Select the clips that are to be cut to the beat, without the music.');
  // One track is the row that is cut: the one with the most of them.
  const many = new Map<ID, number>();
  for (const c of asked) many.set(c.trackId, (many.get(c.trackId) ?? 0) + 1);
  const trackId = Array.from(many).reduce((best, one) => (one[1] > best[1] ? one : best))[0];
  if (many.size > 1) return none('These clips lie on several tracks. Select those of one track.');
  const track = p.tracks[trackId];
  if (!track) return none('Select the clips that are to be cut to the beat, without the music.');
  const name = (id: ID): string => p.tracks[id].name || trackLabel(p, p.tracks[id]);
  if (track.locked) return none(`${name(trackId)} is locked. Unlock it to cut to the beat.`);

  const chosen = new Set(asked.map((c) => c.id));
  const row = clipsOnTrack(p, trackId);
  const from = Math.min(...asked.map((c) => c.start));
  const end = Math.max(...asked.map(clipEnd));
  const first = row.findIndex((c) => chosen.has(c.id));
  const after = row.slice(first);
  const own = new Set(row.map((c) => c.id));
  const partners = new Map<ID, Clip[]>();
  const moving = new Set<ID>();
  for (const c of after) {
    const mine = linkedIds(p, c.id)
      .filter((id) => !own.has(id) && !moving.has(id))
      .map((id) => p.clips[id]);
    partners.set(c.id, mine);
    for (const { id } of mine) moving.add(id);
  }
  for (const id of moving) {
    const on = p.tracks[p.clips[id].trackId];
    if (on?.locked)
      return none(`${name(on.id)} is locked, and clips on it are linked to these. Unlock it first.`);
  }

  // Beats some way after the clips as well: they can become longer.
  const songs = songsUnder(p, from, end + Math.round((end - from) / 2), moving);
  const beats = songs.flatMap((song) => {
    const inFile = beatsOfClip(p, song)!;
    const says =
      request.every === 'nearest' ? null : countedBeats(inFile, Math.max(1, Math.round(request.every)));
    return heardIn(p, song).map(({ frame, number }) => ({ frame, wanted: !says || says[number] }));
  });
  if (!beats.length) return none(NO_BEATS_UNDER);
  const steps = beats.slice(1).map((b, i) => b.frame - beats[i].frame);
  const step = steps.sort((a, b) => a - b)[steps.length >> 1] ?? 1;
  const gap = request.every === 'nearest' ? step : step * request.every;

  const plan = none(null);
  const patches = new Map<ID, Partial<Clip>>();
  /** Where each clip of the row goes, and how long it is there. */
  const went: { was: Clip; start: number; duration: number }[] = [];
  let shift = 0;
  for (const c of after) {
    const start = c.start + shift;
    let duration = c.duration;
    const mine = partners.get(c.id)!;
    const near = mine.filter(
      (d) => Math.abs(clipEnd(d) - clipEnd(c)) <= (TOGETHER * p.settings.fpsNum) / p.settings.fpsDen,
    );
    if (chosen.has(c.id)) {
      const cutWith = [c, ...near];
      const most =
        start + c.duration + Math.min(...cutWith.map((d) => handles(d, mediaExtent(p, d), p).tail));
      const least = start + Math.max(1, ...near.map((d) => c.duration - d.duration + 1));
      const to = endOn(beats, request.every === 'nearest' ? clipEnd(c) : null, start, gap, least, most);
      if (to) duration = to.frame - start;
      (to ? (to.wanted ? plan.cut : plan.early) : plan.left).push(c.id);
    }
    const by = duration - c.duration;
    if (by) {
      patches.set(c.id, { ...retime(c, c.start, c.start + duration, p), start });
      for (const d of near)
        patches.set(d.id, { ...retime(d, d.start, clipEnd(d) + by, p), start: d.start + shift });
      plan.spans.push({ from: start + Math.min(c.duration, duration), by });
    }
    if (shift)
      for (const d of [c, ...mine]) if (!patches.has(d.id)) patches.set(d.id, { start: d.start + shift });
    went.push({ was: c, start, duration });
    shift += by;
  }
  if (!plan.spans.length) return plan;

  // What lies over the clips without being linked goes with the one it begins on: a title, a cutaway.
  // Sound that is not linked is the music, or lies to it, and stays.
  for (const d of Object.values(p.clips)) {
    const on = p.tracks[d.trackId];
    if (!on || on.kind !== 'video' || on.locked || leave.has(on.id) || own.has(d.id) || moving.has(d.id))
      continue;
    const under = went.findLast(({ was }) => was.start <= d.start);
    if (!under) continue;
    const past = d.start >= clipEnd(under.was);
    const to = past
      ? d.start - clipEnd(under.was) + under.start + under.duration
      : Math.min(d.start - under.was.start + under.start, under.start + under.duration - 1);
    if (to === d.start) continue;
    patches.set(d.id, { start: to });
    moving.add(d.id);
  }
  plan.edits = Array.from(patches, ([id, patch]): Edit => ({ op: 'updateClip', id, patch }));
  plan.edits.push(...separateClips(applyEdits(p, plan.edits), moving));
  return plan;
}

/**
 * The beat a clip that begins at `start` is to end on, from `least` to `most`: the one nearest to `near`,
 * or without it the first that is counted and leaves it at least half of `gap`. Null where none is.
 */
function endOn(
  beats: readonly { frame: number; wanted: boolean }[],
  near: number | null,
  start: number,
  gap: number,
  least: number,
  most: number,
): { frame: number; wanted: boolean } | null {
  // A cut in every other frame is none that anybody wants: half a beat is the least there is.
  const reached = beats.filter(({ frame }) => frame >= least && frame >= start + 2 && frame <= most);
  if (near !== null) {
    const best = reached.reduce<(typeof reached)[number] | null>(
      (a, b) => (!a || Math.abs(b.frame - near) < Math.abs(a.frame - near) ? b : a),
      null,
    );
    return best && Math.abs(best.frame - near) <= 2 * gap ? { frame: best.frame, wanted: true } : null;
  }
  const wanted = beats.find((b) => b.wanted && b.frame >= start + gap / 2);
  // Before the first beat, after the last and in a pause of the song there is nothing to cut to.
  if (!wanted || wanted.frame > start + 2 * gap) return null;
  if (wanted.frame >= least && wanted.frame <= most) return wanted;
  const early = reached.findLast(({ frame }) => frame < wanted.frame);
  return early ? { frame: early.frame, wanted: false } : null;
}
