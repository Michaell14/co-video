/**
 * Why something cannot be done at the moment: what a button or an entry of a menu that is off says to
 * whoever asks it. Each is a short sentence that says what is missing, and one thing is said in one way.
 */
import { mayEdit, refusalNotice, type Editing } from './access';

/** Why somebody may change nothing in the project, or null for who may. It comes before all others. */
export const whyNoEdit = (who: Editing): string | null => (mayEdit(who) ? null : refusalNotice(who));

export const NOTHING_TO_UNDO = 'Nothing to undo.';
export const NOTHING_TO_REDO = 'Nothing to redo.';

const byFinger = (): boolean =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
/** Said by what is about the selected clips while there are none. */
export const clipFirst = (): string => (byFinger() ? 'Tap a clip first.' : 'Select a clip first.');
export const SOUND_FIRST = 'Select a clip with sound.';
export const TWO_CLIPS_FIRST = 'Select two or more clips first.';
export const COMPOUND_FIRST = 'Select a compound clip first.';
export const NO_COMPOUND_OPEN = 'No compound clip is open.';

export const NOTHING_COPIED = 'Nothing has been copied yet.';
export const ATTRIBUTES_FIRST = 'Copy the attributes of a clip first.';
export const TITLE_FIRST = 'Copy the attributes of a title first.';

export const NO_CAPTIONS = 'There are no captions yet. Drop an .srt or a .vtt file into the window.';
export const ON_A_LARGER_SCREEN = 'The list of captions needs a larger screen.';

export const NO_GRADE = 'This clip has no grade yet.';
export const GRADE_FIRST = 'Copy a grade first.';
export const NOTHING_TO_RESET = 'Nothing to reset.';

export const NO_LUT = 'No LUT is loaded.';

export const RAMP_SETS_THIS = 'The speed ramp sets this.';
export const POINT_FIRST = 'Choose a point of the ramp first.';
export const TWO_POINTS = 'A ramp needs two points.';

export const NO_SOUND = 'There is no sound on the timeline yet.';

export const FIRST_ALREADY = 'It is first already.';
export const LAST_ALREADY = 'It is last already.';
export const TOP_ALREADY = 'It is at the top already.';
export const BOTTOM_ALREADY = 'It is at the bottom already.';
export const lastTrack = (kind: 'video' | 'audio'): string => `The last ${kind} track stays.`;

export const NO_RANGE = 'No in or out point is set.';
/** A finger has no key to press. Its menu has “Add marker here” above the entry that says this. */
export const noMarkers = (): string => `There are no markers yet.${byFinger() ? '' : ' Press M to add one.'}`;
export const NO_GAP = 'There is no gap here.';
export const TOUCHES_NO_SOUND = 'This clip touches no other sound.';

export const NO_KEYFRAME_HERE = 'There is no keyframe at the playhead.';
export const TWO_KEYFRAMES = 'It takes two keyframes: one it goes from and one it goes to.';
export const GOES_STRAIGHT =
  'What is hidden goes straight from one keyframe to the next, so that it stays on what it covers.';
export const NOTHING_ANIMATED = 'Nothing is animated here.';
export const NO_POINT_BEFORE = 'There is no volume point before the playhead.';
export const NO_POINT_AFTER = 'There is no volume point after the playhead.';
export const NO_POINTS = 'This track has no volume points.';
