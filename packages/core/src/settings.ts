/**
 * How the settings inside a nested value of a clip or a track are kept apart in the shared document.
 *
 * A clip is one flat `Y.Map`, and of two people who write under one key at the same moment one wins
 * the whole of it. For a position that is right. For a grade, a title or a list of effects it is
 * not: whoever moves Contrast has nothing to say about Exposure. So a setting that is changed is
 * written under a key of its own beside the nested value it belongs to:
 *
 *   grade.exposure              one setting: also of text, mask, steady, shape, eq and compressor
 *   text.stroke.width           one level further down
 *   kf.opacity                  the keyframes of one property, or null: none
 *   fx.<effect>                 an effect the list does not have, or null: it is gone
 *   fx.<effect>.enabled         one switch of an effect
 *   fx.<effect>.params.radius   one parameter of an effect
 *   fx.<effect>.at              its place in the order
 *
 * These are the own keys. Every one has a dot in it, and no field of a clip or a track has. The
 * nested value itself, under the name of the field, is the whole value. Whatever is new is written
 * whole, as it always was: a clip that is added, the copy of one, an opened file. Reading lays the
 * own keys over the whole value (`composed`), and nothing after that knows there are any. A document
 * from before there were own keys reads as it did, and is not written to for being opened.
 *
 * What is one control is one value: the keyframes of one property, a curve, a wheel, the words of a
 * title. A transition stays whole as well, since what its settings mean hangs on its type.
 */
import {
  DEFAULT_COMPRESSOR,
  DEFAULT_DUCK,
  DEFAULT_EQ,
  DEFAULT_GRADE,
  DEFAULT_MASK,
  DEFAULT_SHAPE,
  DEFAULT_STEADY,
  DEFAULT_TEXT,
} from './defaults';
import type { EffectInstance, ID } from './types';
import { deepEqual } from './util';

type Json = Record<string, unknown>;
/** Turns the nested value of a field into a well-formed one, as the store reads it. */
type Read = (value: unknown) => unknown;

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
/** `__proto__` as a key would replace the prototype of the record it is written to. */
const isSafeKey = (key: string): boolean => key !== '__proto__';

/**
 * The fields that are one object with a fixed set of settings, or null. Which settings there are
 * follows from the neutral values: what is a plain object there is gone into, and everything else is
 * one setting. A setting that is added to one of these gets its key by itself.
 */
const SHAPED: Readonly<Record<string, object>> = {
  grade: DEFAULT_GRADE,
  text: DEFAULT_TEXT,
  mask: DEFAULT_MASK,
  steady: DEFAULT_STEADY,
  shape: DEFAULT_SHAPE,
  eq: DEFAULT_EQ,
  compressor: DEFAULT_COMPRESSOR,
  duck: DEFAULT_DUCK,
};

/**
 * The fields that are there only while their whole value is. What a title says, which shape a shape
 * is, where a mask cuts the picture and how a camera shook have no neutral value: settings without the
 * thing they are settings of would put a title, a shape or a mask there that nobody made. A grade, an equaliser and
 * a compressor do nothing while they are neutral, and are there as soon as one setting is: two
 * people can begin the first grade of a clip at the same moment.
 */
const MADE_WHOLE: ReadonlySet<string> = new Set(['text', 'mask', 'steady', 'shape']);

/** What the own keys of these two begin with. Those of any other field begin with its name. */
const KEYFRAMES = 'kf.';
const EFFECTS = 'fx.';
/** What comes between the id of an effect and the name of a parameter of it. */
const PARAMS = 'params.';

/**
 * The furthest place an effect can have, either way. Between two whole numbers of this size there
 * is room for a great many places still, and nobody gets there one effect at a time. A place beyond
 * it is the work of something broken, and is read as none.
 */
const MAX_PLACE = 1e6;

/** The settings of each field of `SHAPED`: the key of each, and the way to it inside the value. */
const SETTINGS: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>> = new Map(
  Object.entries(SHAPED).map(([field, neutral]) => {
    const out = new Map<string, readonly string[]>();
    const walk = (at: object, path: readonly string[]): void => {
      for (const [name, value] of Object.entries(at)) {
        const to = [...path, name];
        if (isObj(value)) walk(value, to);
        else out.set([field, ...to].join('.'), to);
      }
    };
    walk(neutral, []);
    return [field, out];
  }),
);

/** The fields whose settings have keys of their own, each with what those keys begin with. */
const PREFIXES: ReadonlyMap<string, string> = new Map([
  ...Object.keys(SHAPED).map((field): [string, string] => [field, `${field}.`]),
  ['keyframes', KEYFRAMES],
  ['effects', EFFECTS],
]);
const FIELDS: ReadonlyMap<string, string> = new Map(
  Array.from(PREFIXES, ([field, prefix]) => [prefix, field]),
);

/** Whether the settings inside the field `field` of a clip or a track have keys of their own. */
export const isNested = (field: string): boolean => PREFIXES.has(field);

/** Whether `key`, of the map of a clip or a track, is an own key. */
export const isOwnKey = (key: string): boolean => key.includes('.');

/** The field that what stands under `key` is part of: the key itself, unless it is an own key. */
export function fieldOf(key: string): string {
  const dot = key.indexOf('.');
  return dot < 0 ? key : (FIELDS.get(key.slice(0, dot + 1)) ?? key.slice(0, dot));
}

/**
 * The key that what stands under the own key `key` hangs on: the effect a parameter is of, and the
 * whole value anything else lies over.
 */
export function holderOf(key: string): string {
  if (!key.startsWith(EFFECTS)) return fieldOf(key);
  const dot = key.indexOf('.', EFFECTS.length);
  return dot < 0 ? 'effects' : key.slice(0, dot);
}

/** What is at the end of `path` in `value`. */
const valueAt = (value: unknown, path: readonly string[]): unknown =>
  path.reduce<unknown>((v, name) => (isObj(v) ? v[name] : undefined), value);

// ───────────────────────────────────────────────────────────── reading ──

/** An effect with its place in the order. */
interface Placed<E> {
  id: ID;
  at: number;
  effect: E;
  /** Whether the whole value has it, so that taking it away has to be said. */
  listed: boolean;
}

const placeOf = (v: unknown): number | undefined =>
  typeof v === 'number' && Math.abs(v) <= MAX_PLACE ? v : undefined;

/** By place, and where two people have given the same one, by id: everybody has to see one order. */
const inPlace = (a: Placed<Json>, b: Placed<Json>): number =>
  a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The effects of the map `flat` in their order, not read yet. Those of the whole value have the
 * places 0, 1, 2 and so on, until they are given another. `own` are the own keys of the effects,
 * sorted.
 *
 * The parameters of an effect are gathered and laid over it once. Anyone who can write to the
 * document can put many thousands of them there, and everybody reads them at every change to the
 * clip: with a copy of all of them made for each, that would stand still.
 */
function placedEffects(flat: Json, own: readonly string[]): Placed<Json>[] {
  const placed = new Map<ID, Placed<Json>>();
  if (Array.isArray(flat.effects)) {
    flat.effects.forEach((effect: unknown, i) => {
      if (isObj(effect) && typeof effect.id === 'string')
        placed.set(effect.id, { id: effect.id, at: i, effect, listed: true });
    });
  }
  const parts: { id: ID; part: string; value: unknown }[] = [];
  for (const key of own) {
    const value = flat[key];
    const name = key.slice(EFFECTS.length);
    const dot = name.indexOf('.');
    if (dot >= 0) {
      parts.push({ id: name.slice(0, dot), part: name.slice(dot + 1), value });
      continue;
    }
    const was = placed.get(name);
    if (value === null) placed.delete(name);
    else if (isObj(value)) {
      const { at: place, ...effect } = value;
      placed.set(name, {
        id: name,
        at: placeOf(place) ?? was?.at ?? 0,
        effect: { ...effect, id: name },
        listed: was?.listed ?? false,
      });
    }
  }
  const params = new Map<Placed<Json>, Json>();
  for (const { id, part, value } of parts) {
    const e = placed.get(id);
    if (!e) continue;
    if (part === 'at') e.at = placeOf(value) ?? e.at;
    else if (part === 'enabled') e.effect = { ...e.effect, enabled: value };
    else if (part.startsWith(PARAMS) && isSafeKey(part.slice(PARAMS.length))) {
      let mine = params.get(e);
      if (!mine) params.set(e, (mine = {}));
      mine[part.slice(PARAMS.length)] = value;
    }
  }
  for (const [e, mine] of params) {
    e.effect = { ...e.effect, params: { ...(isObj(e.effect.params) ? e.effect.params : {}), ...mine } };
  }
  return Array.from(placed.values()).sort(inPlace);
}

/** The field `field` of the map `flat`, with its own keys `own`, which are sorted, laid over it. */
function composedField(flat: Json, field: string, own: readonly string[]): unknown {
  const value = flat[field];
  if (field === 'effects') return placedEffects(flat, own).map((e) => e.effect);
  if (field === 'keyframes') {
    const out: Json = isObj(value) ? { ...value } : {};
    for (const key of own) {
      const path = key.slice(KEYFRAMES.length);
      if (!isSafeKey(path)) continue;
      if (flat[key] === null) delete out[path];
      else out[path] = flat[key];
    }
    return out;
  }
  if (!isObj(value) && MADE_WHOLE.has(field)) return value;
  let out: Json | null = null;
  for (const key of own) {
    const path = SETTINGS.get(field)?.get(key);
    if (!path) continue;
    out ??= isObj(value) ? { ...value } : {};
    let into = out;
    // Copied on the way down: what the document holds is never written to.
    for (const name of path.slice(0, -1)) {
      const next = into[name];
      into = into[name] = isObj(next) ? { ...next } : {};
    }
    into[path[path.length - 1]] = flat[key];
  }
  return out ?? value;
}

/**
 * The map of a clip or a track, as JSON, the way it would be if each of its nested values had been
 * written whole: what the readers of the store take. Without own keys it is the very object that
 * was handed over. An own key that nothing is known of is left out, and stays in the document.
 */
export function composed(flat: Json): Json {
  // The order the keys come in is not the same for everybody.
  const own = Object.keys(flat).filter(isOwnKey).sort();
  if (!own.length) return flat;
  const byField = new Map<string, string[]>();
  for (const key of own) {
    const field = fieldOf(key);
    const keys = byField.get(field);
    if (keys) keys.push(key);
    else if (isNested(field)) byField.set(field, [key]);
  }
  const out: Json = {};
  for (const key of Object.keys(flat)) if (!isOwnKey(key)) out[key] = flat[key];
  for (const [field, keys] of byField) out[field] = composedField(flat, field, keys);
  return out;
}

/** `now`, with every part of it that reads the same as in `was` being the object it was there. */
function sameParts(was: unknown, now: unknown): unknown {
  if (was === now) return was;
  if (Array.isArray(was) && Array.isArray(now)) {
    const out = now.map((v, i) => (i < was.length ? sameParts(was[i], v) : v));
    return out.length === was.length && out.every((v, i) => v === was[i]) ? was : out;
  }
  if (!isObj(was) || !isObj(now)) return now;
  const keys = Object.keys(now);
  const out: Json = {};
  for (const key of keys) out[key] = Object.hasOwn(was, key) ? sameParts(was[key], now[key]) : now[key];
  const same = keys.length === Object.keys(was).length && keys.every((k) => Object.hasOwn(was, k));
  return same && keys.every((k) => out[k] === was[k]) ? was : out;
}

/**
 * Give the entity `now`, which has just been read, those nested values of `was`, the same entity as
 * it was read before, that have not changed. A value put together out of own keys is another object
 * each time, and whatever is kept by the identity of a grade, a curve or an effect would be made
 * anew with every change to its clip.
 */
export function keepNested<T extends object>(was: T | undefined, now: T): T {
  if (!was) return now;
  const into = now as Json;
  for (const field of PREFIXES.keys()) {
    if (into[field] && into[field] !== (was as Json)[field])
      into[field] = sameParts((was as Json)[field], into[field]);
  }
  return now;
}

/**
 * The settings of `value`, the well-formed nested value of `field`, each by its own key. Not for
 * effects, which have an order besides (see `effectWrites`).
 */
export function settingsOf(field: string, value: unknown): Map<string, unknown> {
  if (!isObj(value)) return new Map();
  if (field === 'keyframes')
    return new Map(Object.entries(value).map(([path, list]) => [KEYFRAMES + path, list]));
  return new Map(Array.from(SETTINGS.get(field) ?? [], ([key, path]) => [key, valueAt(value, path)]));
}

// ───────────────────────────────────────────────────────────── writing ──

/** What to change of the map of a clip or a track: the values to set, and the keys to delete. */
export interface Writes {
  set: Map<string, unknown>;
  drop: Set<string>;
}

/** Which items of `ranks` to leave where they are, so that the fewest move: the longest rising run. */
function longestRise(ranks: readonly number[]): Set<number> {
  /** For each length, the index of the lowest rank that a rising run of that length ends with. */
  const ends: number[] = [];
  const before: number[] = [];
  ranks.forEach((rank, i) => {
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ranks[ends[mid]] < rank) lo = mid + 1;
      else hi = mid;
    }
    before[i] = lo > 0 ? ends[lo - 1] : -1;
    ends[lo] = i;
  });
  const out = new Set<number>();
  for (let i = ends.length ? ends[ends.length - 1] : -1; i >= 0; i = before[i]) out.add(i);
  return out;
}

/**
 * The place of each of `ids` for them to come in this order. As few as possible of those in `now`,
 * the effects there are in the order they are in, get another than they have: moving one effect
 * then writes one place, and of two people who move different ones both have their way.
 *
 * What goes between two that stay goes to the middle between them. After some fifty at one spot
 * there is no number left there, and a place somebody else has written may leave no room either.
 * Then all of them are numbered afresh.
 */
function placesFor(ids: readonly ID[], now: readonly Placed<EffectInstance>[]): Map<ID, number> {
  const rank = new Map(now.map((e, i) => [e.id, i]));
  const known = ids.filter((id) => rank.has(id));
  const stay = longestRise(known.map((id) => rank.get(id) as number));
  const stays = new Set(known.filter((_, i) => stay.has(i)));
  const places = new Map<ID, number>();
  for (const e of now) if (stays.has(e.id)) places.set(e.id, e.at);
  for (let from = 0; from < ids.length; from++) {
    if (places.has(ids[from])) continue;
    let to = from + 1;
    while (to < ids.length && !stays.has(ids[to])) to++;
    const n = to - from;
    const above = places.get(ids[from - 1]);
    const below = places.get(ids[to]);
    for (let k = 0; k < n; k++) {
      const place =
        below === undefined
          ? (above ?? -1) + 1 + k
          : above === undefined
            ? below - n + k
            : above + ((below - above) * (k + 1)) / (n + 1);
      places.set(ids[from + k], place);
    }
    from = to;
  }
  const rises = ids.every((id, i) => {
    const place = placeOf(places.get(id));
    if (place === undefined || i === 0) return place !== undefined;
    // Two that both stay are in order already, also where they have the same place.
    return (places.get(ids[i - 1]) as number) < place || (stays.has(id) && stays.has(ids[i - 1]));
  });
  if (!rises) ids.forEach((id, i) => places.set(id, i));
  return places;
}

/** Whether an effect of this id can have own keys. Those that `newId` makes can. */
const isPlainId = (id: ID): boolean => id.length > 0 && !id.includes('.') && isSafeKey(id);

/** What to write for the effects of `flat` to be `wanted`, or null when own keys cannot say it. */
function effectWrites(
  flat: Json,
  own: readonly string[],
  wanted: readonly EffectInstance[],
  read: Read,
): Writes | null {
  const ids = wanted.map((e) => e.id);
  const want = new Set(ids);
  if (want.size !== ids.length || !ids.every(isPlainId)) return null;
  // What nobody can read is left alone, unless something is written in its place.
  const now = placedEffects(flat, own).flatMap((e): Placed<EffectInstance>[] => {
    const [effect] = read([e.effect]) as EffectInstance[];
    return effect ? [{ ...e, effect }] : [];
  });
  if (!now.every((e) => isPlainId(e.id))) return null;
  const parts = new Map<ID, string[]>();
  for (const key of own) {
    const effect = holderOf(key);
    if (effect === 'effects') continue;
    const keys = parts.get(effect);
    if (keys) keys.push(key);
    else parts.set(effect, [key]);
  }
  const set = new Map<string, unknown>();
  const drop = new Set<string>();
  /** The effect goes, or is written anew: nothing that was said of the old one is to lie over it. */
  const dropParts = (key: string): void => {
    for (const part of parts.get(key) ?? []) drop.add(part);
  };
  for (const { id, listed } of now) {
    if (want.has(id)) continue;
    const key = EFFECTS + id;
    dropParts(key);
    if (listed) set.set(key, null);
    else drop.add(key);
  }
  const places = placesFor(ids, now);
  const there = new Map(now.map((e) => [e.id, e]));
  for (const { id, type, enabled, params } of wanted) {
    const key = EFFECTS + id;
    const place = places.get(id);
    const was = there.get(id);
    if (
      !was ||
      was.effect.type !== type ||
      Object.keys(was.effect.params).some((name) => !Object.hasOwn(params, name))
    ) {
      dropParts(key);
      set.set(key, { type, enabled, params, at: place });
      continue;
    }
    if (place !== was.at) set.set(`${key}.at`, place);
    if (enabled !== was.effect.enabled) set.set(`${key}.enabled`, enabled);
    for (const [name, value] of Object.entries(params)) {
      if (!deepEqual(was.effect.params[name], value)) set.set(`${key}.${PARAMS}${name}`, value);
    }
  }
  return { set, drop };
}

/**
 * What to write to the map of a clip or a track, `flat` as JSON, for its field `field` to read as
 * `value`: the settings that read differently now, each under its own key, and nothing else. `read`
 * is the reader of the field: what is compared is what everybody sees.
 *
 * An own key is never deleted for having the value again that is under it. For somebody who has set
 * it to something else meanwhile, deleting it is no answer, and setting it is.
 *
 * `asOne` says to write the value whole all the same, for a document that code from before there
 * were own keys may write to as well.
 */
export function settingWrites(flat: Json, field: string, value: unknown, read: Read, asOne = false): Writes {
  const prefix = PREFIXES.get(field) as string;
  const own = Object.keys(flat)
    .filter((key) => key.startsWith(prefix))
    .sort();
  /** What a clip or a track has that nothing is written for. */
  const none = field === 'effects' ? [] : field === 'keyframes' ? {} : null;
  /** The whole value, and nothing of its own keys left to lie over it. */
  const whole = (v: unknown): Writes => ({
    set: new Map(deepEqual(flat[field] ?? none, v) ? [] : [[field, v]]),
    drop: new Set(own),
  });

  const want = read(value);
  // What cannot be read cannot be compared either.
  if (want === undefined) return whole(value);
  const now = read(own.length ? composedField(flat, field, own) : flat[field]) ?? none;
  if (deepEqual(now, want)) return { set: new Map(), drop: new Set() };
  // That there is none now is written also where the whole value says so already and all there was
  // is own keys: it is what this person has said last, and nobody else's to take back. The own keys
  // of something that is made whole mean nothing without it, and are left lying until it is made anew.
  if (want === null)
    return { set: new Map([[field, null]]), drop: new Set(MADE_WHOLE.has(field) ? [] : own) };
  if (asOne || (now === null && MADE_WHOLE.has(field))) return whole(value);
  if (field === 'effects') return effectWrites(flat, own, want as EffectInstance[], read) ?? whole(value);

  const set = new Map<string, unknown>();
  const drop = new Set<string>();
  // Where there was none, it is one with neutral settings that is changed.
  const settings = settingsOf(field, now ?? read({}));
  const wanted = settingsOf(field, want);
  for (const [key, v] of wanted) if (!deepEqual(settings.get(key), v)) set.set(key, v);
  // Only the properties that are animated come and go: a value of the other fields has all its settings.
  for (const key of settings.keys()) {
    if (wanted.has(key)) continue;
    if (isObj(flat[field]) && Object.hasOwn(flat[field], key.slice(prefix.length))) set.set(key, null);
    else drop.add(key);
  }
  // One that has every setting neutral is another thing than none.
  if (now === null && !set.size) set.set(field, {});
  return { set, drop };
}
