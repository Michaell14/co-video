/**
 * Clear voice, the noise and the hum taken out from under a voice: what a screen calls for it.
 *
 * `clearVoiceAt` says which clips a strength is set on, how strong it is and, once the noise of their
 * files is known, what it does to them in words. `hearNoise` has the noise listened to, which takes a
 * while the first time and says how far it is. `setClearVoiceIn` sets the strength in one step. Nobody
 * has to wait for the listening before they set it: a preview follows as soon as it knows the noise.
 *
 * What is done with the sound, and what is said of a noise, is in packages/engine (`audio/clean.ts`,
 * `audio/clear-voice.ts`).
 */
import {
  calledTrack,
  isCompound,
  sourceSpan,
  withLinked,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import { clearVoiceWords, noiseFound, type NoisePrint, type Unheard } from '@tandem/engine';
import { listed } from '../ui/listed';
import { mayEdit, refusalNotice } from './access';
import { takesPartners, useUI } from './ui';
import { unheardSaid, type FileHost } from './unheard';
import { SOUND_FIRST } from './why';

/** What is needed of the open project. A `Session` is one. */
export interface VoiceHost extends FileHost {
  speech: {
    knownPrint(id: ID): NoisePrint | null;
    whyNoiseUnheard(id: ID): Unheard | null;
    noiseLeft(id: ID): boolean;
    ready(ids: readonly ID[], signal?: AbortSignal, noisy?: readonly ID[]): Promise<void>;
    progress(): number;
    subscribe(fn: () => void): () => void;
  };
}

export interface ClearVoice {
  /** The sound clips it is set on: those that were asked for, and the sound linked to them if they were not taken alone. */
  clips: ID[];
  /** 0 to 100, and 0 is off. Null where not all of them have the same. */
  strength: number | null;
  /**
   * The other pieces of the same recordings on this timeline that are at another strength. The noise
   * is heard to come and go where one of them is cut to one of `clips`.
   */
  pieces: ID[];
  /** What it does to them, in full sentences; null while their noise is not known. */
  says: string | null;
  /** The files whose noise is not known yet, and whether somebody has given up on one of them. */
  unknown: ID[];
  left: boolean;
  /** Why it cannot be set, in a full sentence; null when it can. */
  refused: string | null;
}

/** Whether the clip plays the sound of a file, which is what has a noise. */
const hasVoice = (c: Clip): boolean => c.type === 'audio' && !isCompound(c) && !!c.assetId;

/**
 * The sound clips among `ids` and what is linked to them: those on unlocked tracks, and the names of the locked
 * ones. Sounds that were taken alone are meant alone: the recorder, and not the cameras it was lined up with.
 * For a picture that was taken alone it is its sound all the same, since it has no other.
 */
function voicesOf(p: Project, ids: readonly ID[]): { open: Clip[]; locked: string[] } {
  const clips = (some: readonly ID[]): Clip[] =>
    some.map((id) => p.clips[id]).filter((c) => c && hasVoice(c));
  const own = takesPartners(useUI.getState(), ids) ? [] : clips(ids);
  const sounds = own.length ? own : clips(withLinked(p, ids));
  const isLocked = (c: Clip): boolean => p.tracks[c.trackId].locked;
  return {
    open: sounds.filter((c) => !isLocked(c)),
    locked: [...new Set(sounds.filter(isLocked).map((c) => calledTrack(p, p.tracks[c.trackId])))],
  };
}

/** The other clips that play the files of `clips` and can be changed. */
function piecesOf(p: Project, clips: readonly Clip[]): Clip[] {
  const files = new Set(clips.map((c) => c.assetId));
  return Object.values(p.clips).filter(
    (c) => hasVoice(c) && files.has(c.assetId) && !p.tracks[c.trackId].locked && !clips.includes(c),
  );
}

/** Why there is nothing to set the strength on. */
function whyNot(p: Project, ids: readonly ID[], locked: readonly string[]): string {
  if (locked.length) return `Unlock ${listed(locked)} to change the sound there.`;
  if (withLinked(p, ids).some((id) => p.clips[id] && isCompound(p.clips[id])))
    return 'Open the compound clip to set Clear voice on the clips inside.';
  return SOUND_FIRST;
}

const UNHEARD = {
  lacks: 'its noise is not known',
  comes: 'Its noise is listened to as soon as the file is here.',
};

/** What Clear voice does to the clips; null while the noise of one of them is not known. */
function wordsFor(s: VoiceHost, p: Project, clips: readonly Clip[]): string | null {
  const all = new Set<string>();
  for (const c of clips) {
    const id = c.assetId!;
    const why = s.speech.whyNoiseUnheard(id);
    const print = s.speech.knownPrint(id);
    if (why) all.add(unheardSaid(s, id, why, UNHEARD));
    else if (!print) return null;
    else if (!print.places.length) all.add('There is no noise to take out of this clip.');
    else {
      const span = sourceSpan(c, p);
      all.add(clearVoiceWords(noiseFound(print, span.in, span.out)));
    }
  }
  if (all.size === 1) return [...all][0];
  return 'The noise is not the same in all of these clips. Select one to see what is done to it.';
}

/** Clear voice on the clips `ids` as things stand: quick enough to be asked for with every change. */
export function clearVoiceAt(s: VoiceHost, ids: readonly ID[]): ClearVoice {
  const p = s.store.get();
  const { open, locked } = voicesOf(p, ids);
  if (!open.length)
    return {
      clips: [],
      strength: null,
      pieces: [],
      says: null,
      unknown: [],
      left: false,
      refused: whyNot(p, ids, locked),
    };
  const strength = open.every((c) => c.clearVoice === open[0].clearVoice) ? open[0].clearVoice : null;
  const unknown = [...new Set(open.map((c) => c.assetId!))].filter(
    (id) => !s.speech.knownPrint(id) && !s.speech.whyNoiseUnheard(id),
  );
  return {
    clips: open.map((c) => c.id),
    strength,
    pieces: piecesOf(p, open)
      .filter((c) => c.clearVoice !== strength)
      .map((c) => c.id),
    says: wordsFor(s, p, open),
    unknown,
    left: unknown.some((id) => s.speech.noiseLeft(id)),
    refused: null,
  };
}

export interface HearNoiseOptions {
  /** Told from 0 to 1 how far the listening is. */
  onProgress?: (part: number) => void;
  /** Aborting it ends the wait with its reason. What has been listened to by then is kept. */
  signal?: AbortSignal;
}

/**
 * Listen to the noise in the files of the clips `ids`, so that `clearVoiceAt` can say what is done to it.
 * Resolves at once where it is known. The page goes on with everything else meanwhile, and what plays
 * goes on playing.
 */
export async function hearNoise(
  s: VoiceHost,
  ids: readonly ID[],
  { onProgress, signal }: HearNoiseOptions = {},
): Promise<void> {
  const files = [...new Set(voicesOf(s.store.get(), ids).open.map((c) => c.assetId!))];
  const off = onProgress && s.speech.subscribe(() => onProgress(s.speech.progress()));
  try {
    await s.speech.ready([], signal, files);
  } finally {
    off?.();
  }
}

/** What came of setting the strength, for whoever asked. */
export interface ClearVoiceSet {
  /** The strength is what was asked for, and the last step to be undone brings back the one before. */
  done: boolean;
  /** What to say, in full sentences: what was done and what was not, or why nothing was. */
  said: string;
}

/**
 * Set the strength of the clips `ids`, 0 to 100, as one step to undo, with `pieces` that of every other
 * piece of the same recordings on this timeline as well.
 */
export function setClearVoiceIn(
  s: VoiceHost,
  ids: readonly ID[],
  strength: number,
  { pieces = false }: { pieces?: boolean } = {},
): ClearVoiceSet {
  const meta = s.getMeta();
  if (!mayEdit(meta)) return { done: false, said: refusalNotice(meta) };
  const p = s.store.get();
  const { open, locked } = voicesOf(p, ids);
  if (!open.length) return { done: false, said: whyNot(p, ids, locked) };
  const all = pieces ? [...open, ...piecesOf(p, open)] : open;
  const clearVoice = Math.min(100, Math.max(0, Math.round(strength)));
  // The store makes no step of what changes nothing.
  s.store.commit(all.map((c): Edit => ({ op: 'updateClip', id: c.id, patch: { clearVoice } })));
  const where = all.length === 1 ? '' : ` in ${all.length} clips`;
  const said = [clearVoice ? `Clear voice is at ${clearVoice}${where}.` : `Clear voice is off${where}.`];
  if (locked.length)
    said.push(
      `${listed(locked)} ${locked.length === 1 ? 'is locked and has' : 'are locked and have'} not changed.`,
    );
  return { done: true, said: said.join(' ') };
}
