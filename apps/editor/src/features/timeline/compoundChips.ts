/**
 * What a compound clip says of itself on the timeline: the name it goes by, and the chips behind
 * the name, each with the sentence that explains it. A clip has only so much room, so the chips
 * are ranked: the ones that say something is wrong are the last to go.
 */
import {
  clipLabel,
  doubtsOf,
  everySequence,
  instanceState,
  instancesIn,
  lookOf,
  MAX_NEST,
  memoByRef,
  missesSound,
  type Clip,
  type ID,
  type Project,
  type Sequence,
} from '@tandem/core';
import type { DecoderGap } from '@tandem/engine';
import type { Arrival } from '../../session/arriving';
import { doubtsTip } from '../../state/followFrame';
import { hides, otherEffects } from '../../state/hiding';
import { arrivalNotice } from '../../state/media';
import { faultChip, pictureLossChip, soundLossChip, undecodable } from '../library/fault';
import { atAnotherSpeed, faultInside, faultSentence, heardInside } from './compoundLook';
import type { LossKind } from './pictureLoss';

/** What a clip that shows a sequence is, as far as its sequence is concerned. */
export interface CompoundFacts {
  /** The name it goes by: that of the sequence it shows. */
  name: string;
  /** What keeps it from showing the sequence: see `instanceState`. */
  state: ReturnType<typeof instanceState>;
  /** How many clips show the same sequence, this one included, in the whole project. */
  uses: number;
  /** It is the sound of one, at a speed or in a direction at which that is not heard. */
  silent: boolean;
  /** It is the picture of one, and the sound inside is not heard because this clip has none with it. */
  unheard: boolean;
  /** What is wrong with a compound clip further inside, so that a part of this one shows nothing; else null. */
  part: string | null;
}

/**
 * How many times each compound clip is shown on a timeline with these clips. A picture and its
 * sound, linked, are two clips and count once.
 */
const shownOn = memoByRef((clips: Sequence['clips']): ReadonlyMap<ID, number> => {
  const uses = new Map<ID, Set<string>>();
  for (const c of instancesIn(clips)) {
    const seq = c.seqId as ID;
    let one = uses.get(seq);
    if (!one) uses.set(seq, (one = new Set()));
    one.add(c.linkId == null ? `clip/${c.id}` : `link/${c.linkId}`);
  }
  return new Map(Array.from(uses, ([seq, one]) => [seq, one.size]));
});

const counted = memoByRef((all: Readonly<Record<ID, Sequence>>): ReadonlyMap<ID, number> => {
  const uses = new Map<ID, number>();
  for (const { clips } of Object.values(all))
    for (const [seq, n] of shownOn(clips)) uses.set(seq, (uses.get(seq) ?? 0) + n);
  return uses;
});

/**
 * What `usesOf` counts, for all of a project's compound clips together: every one in view says how
 * often it is used, at every step of a drag, and only the timeline that changed is gone through again.
 */
export const usesIn = (p: Project, seq: ID): number => counted(everySequence(p)).get(seq) ?? 0;

/** What `clip`, which is on the timeline `p` shows, is as a compound clip; null when it is none. */
export function compoundFacts(p: Project, clip: Clip): CompoundFacts | null {
  if (clip.seqId == null) return null;
  const audio = clip.type === 'audio';
  const fault = faultInside(p, clip);
  return {
    name: clipLabel(p, clip),
    state: instanceState(p, clip),
    uses: usesIn(p, clip.seqId),
    silent: audio && atAnotherSpeed(clip),
    unheard: missesSound(p, clip, heardInside),
    part: fault && faultSentence(p, fault, audio),
  };
}

/** What a compound clip shows nothing for, in the words that follow its name where it is read out. */
export const STATE_SPOKEN: Record<Exclude<CompoundFacts['state'], 'ok'>, string> = {
  missing: 'its contents are missing',
  loop: 'placed inside itself, shows nothing',
  deep: 'nested too deep, shows nothing',
  empty: 'nothing inside',
};

/** Why the sound inside a picture is not heard, and what to do about it. */
export const unheardSentence = (clip: Clip): string =>
  atAnotherSpeed(clip)
    ? 'This clip has a picture only, so the sound inside is not heard; set it to normal speed, then add its sound.'
    : 'This clip has a picture only, so the sound inside is not heard; add its sound from its menu or the inspector.';

/** What is said of several clips that show one compound clip. */
export const usesSentence = (uses: number): string =>
  `${uses} clips show this compound clip, and a change inside shows in all of them; make an independent copy to change this one only.`;

export type ChipId =
  | 'missing'
  | 'loop'
  | 'deep'
  | 'part'
  | 'offline'
  | 'arriving'
  | 'undecodable'
  | 'overlap'
  | 'sync'
  | 'silent'
  | 'unheard'
  | 'lost'
  | 'check'
  | 'empty'
  | 'speed'
  | 'freeze'
  | 'uses'
  | 'linked'
  | 'hides'
  | 'effects'
  | 'look'
  | 'graded';

export interface Chip {
  id: ChipId;
  /** What it says, the longest wording first. An empty one is the icon by itself. */
  texts: readonly string[];
  /** The sentence it has for whoever asks. */
  tip: string;
  /** Something is wrong with the clip, or it is not what it seems. */
  warn?: boolean;
}

/** What else there is to say of the clip: what it says of itself as any clip does. */
export interface ChipFacts {
  /** What is behind it cannot be had: a file inside, or the sequence itself. */
  missing: boolean;
  /** A file inside that somebody else is sending at this moment. */
  arrival?: Arrival | null;
  undecodable: boolean;
  gap: DecoderGap | null;
  soundLost: LossKind | null;
  /** The picture that a file inside is without. */
  pictureLost?: LossKind | null;
  /** What is lost of the picture or the sound is not in the file, which was cut off. */
  lossCut?: boolean;
  overlapping: boolean;
  /** How far it is out of sync, as it is written, and the sentence about it; null when it is not. */
  drift: { text: string; tip: string } | null;
  /** Its speed as it is written: “Ramp”, “200%”. Null at normal speed. */
  speed: string | null;
  /** The slowest and the fastest of a ramp. */
  speeds: string | null;
}

/**
 * Every chip of a compound clip, the ones that matter most first: what keeps it from showing
 * anything, what is wrong with a part of it, what it is, and last what was done to it.
 */
export function chipsOf(clip: Clip, facts: CompoundFacts, more: ChipFacts): Chip[] {
  const sound = clip.type === 'audio';
  const chips: Chip[] = [];
  if (facts.state === 'missing')
    chips.push({
      id: 'missing',
      texts: ['Missing', ''],
      tip: 'The compound clip that was shown here has been deleted; undo that, or delete this clip.',
    });
  if (facts.state === 'loop')
    chips.push({
      id: 'loop',
      texts: ['Loop', ''],
      tip: 'This compound clip has been placed inside itself and shows nothing here; delete this clip.',
      warn: true,
    });
  if (facts.state === 'deep')
    chips.push({
      id: 'deep',
      texts: ['Too deep', ''],
      tip: `Compound clips can be nested ${MAX_NEST} deep at most, so this one shows nothing; take apart one of those around it.`,
      warn: true,
    });
  if (facts.part)
    chips.push({
      id: 'part',
      texts: [sound ? 'Part not heard' : 'Part not shown', ''],
      tip: facts.part,
      warn: true,
    });
  if (more.missing && facts.state !== 'missing')
    chips.push({
      id: 'offline',
      texts: ['Offline', ''],
      tip: 'A file inside this compound clip is offline; relink it in the library.',
    });
  if (more.arrival)
    chips.push({
      id: 'arriving',
      texts: [`Uploading, ${more.arrival.percent}%`, `${more.arrival.percent}%`, ''],
      tip: `${arrivalNotice(more.arrival, 'a file inside this compound clip')}.`,
    });
  if (more.undecodable && !more.missing)
    chips.push({
      id: 'undecodable',
      texts: [faultChip(more.gap), ''],
      tip: `${undecodable('a file inside this compound clip', sound ? 'audio' : 'video', more.gap)}${
        more.gap === 'insecure' ? '; open it over HTTPS.' : '; convert the file, or use another browser.'
      }`,
    });
  if (more.overlapping)
    chips.push({
      id: 'overlap',
      texts: ['Overlap', ''],
      tip: 'This clip shares frames with another one on its track; move it, or put it on a free track.',
      warn: true,
    });
  if (more.drift) chips.push({ id: 'sync', texts: [more.drift.text], tip: more.drift.tip, warn: true });
  if (facts.silent && facts.state !== 'missing')
    chips.push({
      id: 'silent',
      texts: ['No sound at this speed', 'No sound', ''],
      tip: 'The sound of a compound clip plays at normal speed only; set this clip to 100%, forwards, to hear it.',
      warn: true,
    });
  if (facts.unheard)
    chips.push({
      id: 'unheard',
      texts: ['Sound inside not heard', 'Not heard', ''],
      tip: unheardSentence(clip),
      warn: true,
    });
  if (more.pictureLost)
    chips.push({
      id: 'lost',
      texts: [pictureLossChip(more.pictureLost), ''],
      tip: more.lossCut
        ? 'A file inside is incomplete, so a part of its picture is missing; replace the file to see it.'
        : 'A file inside is damaged, so a part of its picture is missing; replace the file to see it.',
      warn: true,
    });
  if (more.soundLost)
    chips.push({
      id: 'lost',
      texts: [soundLossChip(more.soundLost), ''],
      tip: more.lossCut
        ? 'A file inside is incomplete, so a part of its sound is missing; replace the file to hear it.'
        : more.soundLost === 'stretch'
          ? 'A stretch of the sound inside could not be decoded and is silent; replace the file to hear it.'
          : 'The sound of a clip inside stops decoding part-way and is silent from there; replace the file to hear it.',
      warn: true,
    });
  const doubts = doubtsOf(clip).length;
  if (doubts) chips.push({ id: 'check', texts: ['Check', ''], tip: doubtsTip(doubts), warn: true });
  if (facts.state === 'empty')
    chips.push({
      id: 'empty',
      texts: ['Empty', ''],
      tip: 'There is nothing inside this compound clip; open it to add clips.',
    });
  if (clip.freeze)
    chips.push({ id: 'freeze', texts: ['Freeze', ''], tip: 'This clip holds one frame of what is inside.' });
  else if (more.speed)
    chips.push({
      id: 'speed',
      texts: [more.speed],
      tip: `${more.speeds ? `Speed ramp, ${more.speeds}` : `Plays at ${more.speed}`}; what is inside keeps its own speed.`,
    });
  if (facts.uses > 1)
    chips.push({
      id: 'uses',
      texts: [`×${facts.uses}`],
      tip: usesSentence(facts.uses),
    });
  if (clip.linkId)
    chips.push({
      id: 'linked',
      texts: [''],
      tip: `Linked to its ${sound ? 'picture' : 'sound'}, so that both move together; unlink them to move one alone.`,
    });
  if (hides(clip))
    chips.push({
      id: 'hides',
      texts: [''],
      tip: 'Something is hidden in this compound clip. The small pictures here still show it.',
    });
  const effects = otherEffects(clip).length;
  if (effects)
    chips.push({
      id: 'effects',
      texts: [String(effects)],
      tip: `${effects === 1 ? 'One effect' : `${effects} effects`} on the compound clip as a whole; the inspector has them.`,
    });
  if (lookOf(clip))
    chips.push({
      id: 'look',
      texts: [''],
      tip: 'A look on the compound clip as a whole; the inspector has it.',
    });
  if (clip.grade?.enabled)
    chips.push({
      id: 'graded',
      texts: [''],
      tip: 'The compound clip is graded as a whole; the colour workspace has its grade.',
    });
  return chips;
}

/** The room a chip takes up, in pixels: its icon and its text, set in the smallest size. */
const chipWidth = (text: string): number => (text ? 22 + text.length * 5.6 : 17);
/** The least that is kept for the name, once a chip is all that would be left. */
const NAME_ROOM = 34;
/** The icon in front of the name, with the edges of the strip. */
const FRAME = 28;

/**
 * The chips a clip `width` pixels wide has room for, in the order they are ranked, and what each
 * of them says there.
 *
 * As a clip gets wider they come in one order: each chip as an icon and then with its word, the
 * first before the second, and once all of them are there the long wordings. The clip has as much
 * of that as it has room for. So a chip that is there at one width is there at every greater one
 * and says no less: chips that made room for each other would come and go as the view zooms.
 */
export function chipsThatFit(
  chips: readonly Chip[],
  width: number,
): { id: ChipId; text: string; tip: string; warn: boolean }[] {
  const out: { id: ChipId; text: string; tip: string; warn: boolean }[] = [];
  let room = width - FRAME;
  /** Give the chip at `at` these words, if there is room. The first may take the room of the name. */
  const say = (at: number, text: string, keepName: boolean): boolean => {
    const before = at < out.length ? chipWidth(out[at].text) + 4 : 0;
    const left = room + before - chipWidth(text) - 4;
    if (left < (keepName ? NAME_ROOM : 0)) return false;
    room = left;
    if (at < out.length) out[at].text = text;
    else out.push({ id: chips[at].id, text, tip: chips[at].tip, warn: chips[at].warn ?? false });
    return true;
  };
  for (let i = 0; i < chips.length; i++) {
    const { texts } = chips[i];
    for (const text of texts.slice(-2).reverse()) if (!say(i, text, i > 0)) return out;
  }
  for (let i = 0; i < chips.length; i++)
    for (const text of chips[i].texts.slice(0, -2).reverse()) if (!say(i, text, true)) return out;
  return out;
}

/** The least of a name that is worth showing: a letter and the dots that say there is more. */
const NAME_LEAST = 20;

/**
 * Whether the chips that are shown leave room for some of the name. A single letter cut in half
 * says less than none; the name is still what the clip is called when it is read out.
 */
export const nameFits = (shown: readonly { text: string }[], width: number): boolean =>
  !shown.length || shown.reduce((room, chip) => room - chipWidth(chip.text) - 4, width - FRAME) >= NAME_LEAST;
