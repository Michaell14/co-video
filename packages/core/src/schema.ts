/**
 * Which layout of the project document it takes to read a value rightly.
 *
 * The document names the layout it is written in (`meta.schema`). A server keeps every build that
 * reads less away from it, and such a build writes nothing in it. So the number costs something:
 * from the edit that raises it on, whoever has a build from before is out of the project until they
 * reload. That is right where their build would lose the value or make something else of it, and
 * wrong everywhere else. `layoutOf` is the one place that knows. The store asks it for everything
 * it writes (`ProjectStore.sayLayout`), and a project file goes by it as well (`fileSchema`).
 *
 *   1  everything there was before compound clips
 *   2  compound clips. The number of a file that holds one, and of documents from back then
 *   3  compound clips, and settings with keys of their own (see `settings.ts`)
 *   4  what a build that knows 3 reads as something else: the entries for 4 in `RULES`
 *   5  what one that knows 4 does: the entries for 5
 *
 * To add something new to the document:
 *
 * - A new field, setting or value that a build of today would lose, play or draw as something else
 *   gets an entry in `RULES`, under the map and the field it is in. 4 has been released, so an entry
 *   says 5 for as long as no build that reads 5 has been, and after that the next number, which
 *   `SCHEMA_VERSION` in `defaults.ts` then becomes.
 * - An entry is given the value of the field and answers for that value, not for the field: what is
 *   neutral, or was there before, needs nothing, and nor does what is not there (null), about which
 *   it is not always asked. It must not write or throw whatever it is given, because undo and files
 *   come through here as well.
 * - A setting inside a nested value (`text`, `effects`, `eq` and the rest of `settings.ts`) has no
 *   entry of its own. The entry of its field is asked for the whole value when that is written, and
 *   when one setting is, for a value that has this setting and nothing else in it. So one entry
 *   covers a title that is pasted and the switch that is moved. It must not expect more in there.
 * - What does no harm unread has no entry: a build from before that shows the project a little less
 *   well is better than one that shows nothing.
 * - Nothing else is to be done. Patches, whole clips and tracks, the settings of the project, undo and
 *   redo, a project written over this one, files, versions and pasted clips all come through here.
 *   Only folders and markers do not, which are written as they are.
 */
import { BASE_SCHEMA, DEFAULT_SETTINGS, MAIN, SETTINGS_SCHEMA } from './defaults';
import { maskKeyOf } from './keyframes';
import { everySequence } from './sequences';
import { composed, fieldOf, isOwnKey } from './settings';
import type { ID, Project } from './types';

/** The maps of the document that hold values with a name, by what they are called there. */
export type LayoutMap = 'settings' | 'assets' | 'tracks' | 'clips' | 'sequences' | 'seqTracks';

/** What an entry can go by besides the value it is asked about. */
export interface Around {
  /**
   * Another field of the same clip, track or asset, or of the settings, by its name: as it is
   * written there, which for a nested value is without the settings that have keys of their own. An
   * entry is asked when its own field is written, so only what stays as it is made is any use, as
   * the type of a clip does.
   */
  field: (name: string) => unknown;
  /** Whether a track of this id is inside a compound clip, or was. */
  inside: (trackId: ID) => boolean;
}

/** The layout it takes to read `value`, or false when every build reads it. */
type Rule = (value: unknown, around: Around) => number | false;

/** The layout of what came with the looks and with the sound of the whole project. */
const LOOKS_AND_SOUND = 4;
/** The layout of what has come since a build that reads 4 is out. */
const SINCE_LOOKS = 5;

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isThere = (v: unknown): boolean => v !== null && v !== undefined;

/** Builds from before play a hard cut: for them a transition is a matter of pictures. */
const crossfade: Rule = (v, { field }) => isThere(v) && field('type') === 'audio' && LOOKS_AND_SOUND;

/** Builds from before play the whole project as if this setting of its sound stood at `neutral`. */
const unless =
  (neutral: number | boolean): Rule =>
  (v) =>
    typeof v === typeof neutral && v !== neutral && LOOKS_AND_SOUND;

/** What takes a layout of its own, by map and field. The tracks inside compound clips go by `tracks`. */
const RULES: Record<'settings' | 'assets' | 'tracks' | 'clips', Readonly<Record<string, Rule>>> = {
  settings: {
    masterVolume: unless(DEFAULT_SETTINGS.masterVolume),
    limiter: unless(DEFAULT_SETTINGS.limiter),
    ceiling: unless(DEFAULT_SETTINGS.ceiling),
  },
  assets: {},
  tracks: {
    /** Builds from before leave the music at full level while somebody speaks. */
    duck: (v) => isObj(v) && v.enabled === true && LOOKS_AND_SOUND,
    /** Builds from before play the whole track at its one volume, and leave the points behind at a cut. */
    volumeKeys: (v) => Array.isArray(v) && v.length > 0 && LOOKS_AND_SOUND,
  },
  clips: {
    /** A clip that shows a compound clip, whether there is such a one or not. */
    seqId: (v) => isThere(v) && SETTINGS_SCHEMA,
    /**
     * A clip on a track inside a compound clip, or on one that was: whoever has not heard that the
     * track is gone has the clip in there still.
     */
    trackId: (v, { inside }) => typeof v === 'string' && inside(v) && SETTINGS_SCHEMA,
    /** Builds from before show black bars where the blurred copy would be, and copy the clip that way. */
    fit: (v) => v === 'blur' && LOOKS_AND_SOUND,
    /**
     * Builds from before show the clip without its look, and those from before an area could be hidden
     * show what is in it.
     */
    effects: (v) => {
      let least: number | false = false;
      for (const e of Array.isArray(v) ? v : []) {
        if (isObj(e) && e.type === 'hideArea') return SINCE_LOOKS;
        if (isObj(e) && e.type === 'look') least = LOOKS_AND_SOUND;
      }
      return least;
    },
    /**
     * Builds from before put the middle of a text where the lower edge of one that grows upwards
     * belongs, and forget what a title was before the frame got another shape. Those from before words
     * could light up show all of them at once, and leave their times behind at a cut.
     */
    text: (v) => {
      if (!isObj(v)) return false;
      if (
        isThere(v.words) ||
        (isObj(v.spoken) && v.spoken.style !== undefined && v.spoken.style !== 'together')
      )
        return SINCE_LOOKS;
      return (v.grow === 'up' || isThere(v.fitted)) && LOOKS_AND_SOUND;
    },
    /**
     * Builds from before leave a mask with keyframes where it was made, and what it hides comes out
     * from under it. Other paths they do not know change nothing for them that is seen.
     */
    keyframes: (v) => {
      if (!isObj(v)) return false;
      for (const path in v) {
        const kfs = v[path];
        if (maskKeyOf(path) && Array.isArray(kfs) && kfs.length > 0) return SINCE_LOOKS;
      }
      return false;
    },
    /** Builds from before show the picture shaking, and at another size. */
    steady: (v) => isObj(v) && v.enabled !== false && SINCE_LOOKS,
    transIn: crossfade,
    transOut: crossfade,
    /** Builds from before play the voice with all of its noise, and copy the clip that way. */
    clearVoice: (v) => typeof v === 'number' && v > 0 && SINCE_LOOKS,
  },
};

/**
 * The layout it takes to read `value`, which stands under `key` in an entry of `map` or in the
 * settings: `BASE_SCHEMA` for what every build reads. Whatever has a key of its own needs the layout
 * that has such keys, and so does everything in the entry of a compound clip and of a track inside.
 */
export function layoutOf(map: LayoutMap, key: string, value: unknown, around: Around): number {
  if (map === 'sequences') return SETTINGS_SCHEMA;
  const own = isOwnKey(key);
  const least = own || map === 'seqTracks' ? SETTINGS_SCHEMA : BASE_SCHEMA;
  const rules = RULES[map === 'seqTracks' ? 'tracks' : map];
  const field = own ? fieldOf(key) : key;
  if (!Object.hasOwn(rules, field)) return least;
  // One setting is asked about as part of a value that has nothing else in it.
  const whole = own ? composed({ [field]: {}, [key]: value })[field] : value;
  return Math.max(least, rules[field](whole, around) || BASE_SCHEMA);
}

/** The layout it takes to read all of a project, whichever of its sequences it shows. */
export function layoutOfProject(project: Project): number {
  let layout = BASE_SCHEMA;
  let entity: Record<string, unknown> = {};
  // Which tracks are inside is no question here: where there is one, there is a compound clip.
  const around: Around = { field: (name) => entity[name], inside: () => false };
  // A project has every value whole, so its entries are asked as they are. Every save comes through
  // here with every clip, so nothing is made anew for each of them.
  const ask = (map: keyof typeof RULES, entities: object[]): void => {
    const rules = Object.entries(RULES[map]);
    if (!rules.length) return;
    for (const one of entities) {
      entity = one as Record<string, unknown>;
      for (const [name, rule] of rules) {
        const value = entity[name];
        // What is not there needs nothing, and most of a clip is not there.
        if (value === null || value === undefined) continue;
        const takes = rule(value, around);
        if (takes && takes > layout) layout = takes;
      }
    }
  };
  ask('settings', [project.settings]);
  ask('assets', Object.values(project.assets));
  for (const [id, { tracks, clips }] of Object.entries(everySequence(project))) {
    if (id !== MAIN) layout = Math.max(layout, SETTINGS_SCHEMA);
    ask('tracks', Object.values(tracks));
    ask('clips', Object.values(clips));
  }
  return layout;
}

/** The layout of a project file that holds compound clips, and nothing newer. */
const COMPOUND_FILE_SCHEMA = 2;

/**
 * The layout a file with `project` in it says it is of. A file has every value whole, so what takes
 * layout 3 in a document is in a file always a compound clip, and that has had a number of its own
 * there since before. Whatever is newer has the same number in both: a build that does not read it
 * turns the file away with a sentence, where it would otherwise open it with something missing and
 * save it like that.
 */
export function fileSchema(project: Project): number {
  const layout = layoutOfProject(project);
  if (layout > SETTINGS_SCHEMA) return layout;
  return layout > BASE_SCHEMA ? COMPOUND_FILE_SCHEMA : BASE_SCHEMA;
}
