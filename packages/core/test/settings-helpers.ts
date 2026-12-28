import {
  DEFAULT_COMPRESSOR,
  DEFAULT_DUCK,
  DEFAULT_EQ,
  DEFAULT_GRADE,
  ProjectStore,
  makeClip,
  tracksOf,
} from '../src';
import type { Clip, ClipType, ID, Track } from '../src';
import { mapOf, open } from './store-sequences-helpers';

/** The clip the tests of settings are about, and the track it is on. */
export interface Subject {
  clip: Clip;
  track: Track;
}
export const CLIP = 'c';

/** A project with one clip on the lowest video track, which nobody can undo adding. */
export function withClip(init: Partial<Clip> = {}, type: ClipType = 'text', client = 1): ProjectStore {
  const s = open(client);
  s.initIfEmpty();
  const track = tracksOf(s.get()).video[0].id;
  s.commit([{ op: 'addClip', clip: makeClip(type, track, { id: CLIP, duration: 90, ...init }) }], {
    undoable: false,
  });
  return s;
}

export const clipOf = (s: ProjectStore): Clip => s.get().clips[CLIP];
export const subject = (s: ProjectStore): Subject => {
  const clip = clipOf(s);
  return { clip, track: s.get().tracks[clip.trackId] };
};
export const change = (s: ProjectStore, patch: Partial<Clip>): void =>
  s.commit([{ op: 'updateClip', id: CLIP, patch }]);

/** The keys of the clip's map that are of one setting only, sorted. */
export const ownKeys = (s: ProjectStore, id: ID = CLIP): string[] =>
  Array.from(mapOf(s, 'clips').get(id)!.keys())
    .filter((key) => key.includes('.'))
    .sort();

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Every setting inside the nested values of a clip and its track, as text, by a name of its own.
 *
 * A grade, an equaliser, a compressor or ducking that is not there reads like a neutral one. A
 * title, a mask, a shape and an effect have an entry besides that says whether there is one, and a
 * transition is one value.
 */
export function settingsIn({ clip, track }: Subject): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (name: string, v: unknown): void => {
    if (isPlain(v)) for (const [key, inner] of Object.entries(v)) walk(`${name}.${key}`, inner);
    else out.set(name, JSON.stringify(v));
  };
  walk('grade', clip.grade ?? DEFAULT_GRADE);
  walk('eq', track.eq ?? DEFAULT_EQ);
  walk('compressor', track.compressor ?? DEFAULT_COMPRESSOR);
  walk('duck', track.duck ?? DEFAULT_DUCK);
  for (const field of ['text', 'mask', 'steady', 'shape'] as const) {
    out.set(field, String(clip[field] !== null));
    if (clip[field]) walk(field, clip[field]);
  }
  for (const field of ['transIn', 'transOut'] as const) out.set(field, JSON.stringify(clip[field]));
  for (const [path, list] of Object.entries(clip.keyframes)) out.set(`kf.${path}`, JSON.stringify(list));
  for (const { id, type, enabled, params } of clip.effects) {
    out.set(`fx.${id}`, type);
    walk(`fx.${id}`, { enabled, params });
  }
  return out;
}

/** The entry of `settingsIn` that says whether what the setting `name` is of is there at all. */
export function holderIn(name: string): string | null {
  const effect = /^(?:fx\.|kf\.fx:)([^.:]+)[.:]/.exec(name);
  if (effect) return `fx.${effect[1]}`;
  const field = /^(text|mask|shape)\./.exec(name);
  return field && field[1];
}
