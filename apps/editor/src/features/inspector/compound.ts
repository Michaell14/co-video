/** What the inspector says of compound clips, and which controls of speed they leave open. */
import {
  MAX_NEST,
  instanceState,
  isCompound,
  linkedIds,
  speedRefusal,
  type Clip,
  type ID,
  type Project,
} from '@tandem/core';
import { rampLead } from '../../state/timing';
import { compoundFacts } from '../timeline/compoundChips';
import { atAnotherSpeed } from '../timeline/compoundLook';

/** What can be the matter with a compound clip: the states of `instanceState`, and a sound that is silent. */
export type CompoundTrouble = 'missing' | 'loop' | 'deep' | 'empty' | 'silent';

/** One sentence for each, beginning with the words the timeline marks such a clip with. */
export const TROUBLE_SAID: Record<CompoundTrouble, string> = {
  missing: 'Missing: the compound clip this shows no longer exists.',
  loop: 'Loop: this compound clip lies inside itself, so it shows nothing here.',
  deep: `Too deep: compound clips play ${MAX_NEST} deep at most, and this one lies deeper.`,
  empty: 'Empty: there is nothing inside yet. Open it to add clips.',
  silent: 'No sound at this speed: the sound of a compound clip plays at normal speed only.',
};

/**
 * What is the matter with a compound clip of the open timeline, of which `clip` is the picture or
 * the sound, or null when all is well. What keeps it from showing anything comes before what
 * keeps only its sound from playing, whichever of its halves is asked about.
 */
export function compoundTrouble(p: Project, clip: Clip): CompoundTrouble | null {
  const state = instanceState(p, clip);
  if (state !== 'ok') return state;
  const silent = [clip.id, ...linkedIds(p, clip.id)]
    .map((id) => p.clips[id])
    .some((c) => c && c.type === 'audio' && c.seqId === clip.seqId && atAnotherSpeed(c));
  return silent ? 'silent' : null;
}

/** What is the matter inside a compound clip that is shown, in the words the timeline has for it. */
export interface TroubleInside {
  /** A part of it is not shown, or of a sound that lies by itself not heard, and why; else null. */
  part: string | null;
  /** The sound inside is not heard, and what to do about it; else null. */
  unheard: string | null;
}

/**
 * What is the matter further inside the compound clip of which `clip` is the picture or the sound,
 * as its chips on the timeline say it, each beginning with the words of its chip.
 */
export function troubleInside(p: Project, clip: Clip): TroubleInside {
  const halves = linkedIds(p, clip.id)
    .map((id) => p.clips[id])
    .filter((c) => c.seqId === clip.seqId);
  let part: string | null = null;
  let unheard: string | null = null;
  for (const c of halves) {
    const facts = compoundFacts(p, c);
    if (facts?.part)
      part ??= `${c.type === 'audio' ? 'Part not heard' : 'Part not shown'}: ${lower(facts.part)}`;
    if (facts?.unheard)
      unheard ??= `Sound inside not heard: this clip has a picture only.${atAnotherSpeed(c) ? ' Set it to normal speed to add its sound.' : ''}`;
  }
  return { part, unheard };
}

/** A sentence as it goes on after a colon. */
const lower = (sentence: string): string => sentence[0].toLowerCase() + sentence.slice(1);

/** Why each way of changing the speed of a selection would be refused; null for one that would not. */
export interface SpeedGates {
  speed: string | null;
  reverse: string | null;
  ramp: string | null;
}

const OPEN: SpeedGates = { speed: null, reverse: null, ramp: null };

/**
 * Which changes of speed the operations refuse for the selected clips `ids` and the groups of
 * linked clips a ramp would reach from them. It is the operations that are asked, with a change
 * of each kind that is not back to normal speed, so a control is out of reach exactly where using
 * it would only have been refused.
 */
export function speedGates(p: Project, ids: readonly ID[], groups: readonly ID[][]): SpeedGates {
  // For a project without compound clips there is nothing to ask.
  if (!groups.some((g) => g.some((id) => isCompound(p.clips[id])))) return OPEN;
  const ramps = Object.fromEntries(
    groups.map((g) => [
      rampLead(p, [...g]),
      [
        { m: 0, v: 1 },
        { m: 1, v: 2 },
      ],
    ]),
  );
  return {
    speed: speedRefusal(p, ids, { speed: 2 }),
    reverse: speedRefusal(p, ids, { reverse: true }),
    ramp: speedRefusal(p, ids, { ramps }),
  };
}
