/** Decisions of the export dialog that need no browser to make, so they can be tested without one. */
import { clipLabel, closedOff, isCompound, type ID, type Project } from '@tandem/core';
import { describeProblem, type ExportWarning } from '@tandem/engine';
import type { Arrival } from '../../session/arriving';
import type { MissingPart } from '../timeline/missingParts';

/**
 * The codec an export will really use: the wanted one where this browser can encode it for the
 * chosen format, size and bit depth, otherwise the browser's first choice. Null while the encoders
 * are still being asked, and when there is none.
 */
export function usableCodec<T>(wanted: T, supported: readonly T[] | null): T | null {
  if (!supported || !supported.length) return null;
  return supported.includes(wanted) ? wanted : supported[0];
}

export interface ProblemPlace {
  clipId: string;
  /** Project frame where the problem starts. */
  frame: number;
}

export interface ProblemGroup {
  key: string;
  /** What is wrong, in finished words: with which file, or why compound clips show nothing. */
  message: string;
  /** The clips it affects, in timeline order. */
  places: ProblemPlace[];
  /** What the decoder said, where it said anything: each different answer once. */
  causes: string[];
  /** Somebody is sending the file at this moment, and the sentence says how far it is. */
  coming?: true;
}

/**
 * A file and what is wrong with it. Sound lost in part and sound lost for good are told apart. The
 * compound clips that show nothing for one and the same reason are of one kind, which has no file.
 */
const kindOf = (w: ExportWarning): string =>
  `${w.assetId}|${w.part}|${w.reason}${w.lost ? `|${w.lost}` : ''}`;

/**
 * What is said of a file that is nowhere yet because somebody is sending it: before an export that it
 * can be waited for, and with one (`exported`) why it is not in it. Null for any other problem.
 */
export const comingNotice =
  (project: Project, arriving: ReadonlyMap<ID, Arrival>, exported = false) =>
  (w: ExportWarning): string | null => {
    const from = w.reason === 'missing' ? arriving.get(w.assetId) : undefined;
    const asset = project.assets[w.assetId];
    if (!from || !asset) return null;
    return exported
      ? `${closedOff(from.who)} was still uploading “${asset.name}”, so it is missing from the export.`
      : `${closedOff(from.who)} is uploading “${asset.name}” (${from.percent}%). Wait for it, or export without it.`;
  };

/** What is said of a file that an export waits for: how far it is, or that nobody is sending it now. */
export function awaitedNotice(project: Project, arriving: ReadonlyMap<ID, Arrival>, id: ID): string {
  const name = `“${project.assets[id]?.name ?? 'A file'}”`;
  const from = arriving.get(id);
  return from
    ? `${closedOff(from.who)} is uploading ${name} (${from.percent}%).`
    : `${name} is not here yet, and nobody is sending it at the moment.`;
}

/**
 * Export problems with the clips that share a file and a fault gathered under one sentence. `coming`
 * has the sentence for a file that is on its way (see `comingNotice`), picture and sound in one.
 */
export function groupProblems(
  warnings: readonly ExportWarning[],
  coming: (w: ExportWarning) => string | null = () => null,
): ProblemGroup[] {
  const groups = new Map<string, ProblemGroup>();
  for (const w of warnings) {
    const onItsWay = coming(w);
    const key = onItsWay ? `${w.assetId}|coming` : kindOf(w);
    let g = groups.get(key);
    if (!g) {
      g = { key, message: onItsWay ?? w.message, places: [], causes: [], ...(onItsWay && { coming: true }) };
      groups.set(key, g);
    }
    if (!g.places.some((p) => p.clipId === w.clipId)) g.places.push({ clipId: w.clipId, frame: w.frame });
    if (w.cause && !g.causes.includes(w.cause)) g.causes.push(w.cause);
  }
  const out = Array.from(groups.values());
  for (const g of out) g.places.sort((a, b) => a.frame - b.frame);
  return out.sort((a, b) => a.places[0].frame - b.places[0].frame);
}

/**
 * The name of the compound clip that `clipId`, a clip of the main timeline, is, or null for any
 * other clip. A problem with a file inside a compound clip is told of the compound clip: without
 * its name, the place would seem to be that of a clip with the file itself.
 */
export function compoundAt(project: Project, clipId: string): string | null {
  const clip = project.clips[clipId];
  return clip && isCompound(clip) ? clipLabel(project, clip) : null;
}

/**
 * What is known to be missing in files that are here and open (`missingParts`), as problems like those
 * the engine finds: the export would name them afterwards, in the same words. Files that `found` tells
 * of already are left out of it, as their clips come out without anything at all.
 */
export function knownLosses(
  project: Project,
  parts: readonly MissingPart[],
  found: readonly ExportWarning[],
): ExportWarning[] {
  const lacking = new Set(found.map((w) => `${w.clipId}|${w.assetId}|${w.part}`));
  return parts.flatMap(({ part: of, clipId, name, assetId, from, lost, cut, cause }) => {
    const part = of === 'sound' ? 'audio' : 'video';
    if (lacking.has(`${clipId}|${assetId ?? ''}|${part}`)) return [];
    const problem = {
      clipId,
      // What is heard of a compound clip is a mix of files, and which of them falls silent is not said.
      assetId: assetId ?? `in ${clipId}`,
      part,
      reason: 'decode-error',
      lost,
      ...(cut && { cut }),
    } as const;
    const message =
      assetId === null
        ? `Some of the sound in “${name}” is ${cut ? 'not there, because a file ends too early' : 'damaged'}, so the export is silent there.`
        : describeProblem(project, problem);
    const frame = from ?? project.clips[clipId].start;
    return [{ ...problem, frame, message, ...(cause && { cause }) }];
  });
}

/** Whether `found` holds a problem that is not among the ones already `shown` to the person. */
export function hasUnseen(found: readonly ExportWarning[], shown: readonly ExportWarning[]): boolean {
  const seen = new Set(shown.map((w) => `${w.clipId}|${kindOf(w)}`));
  return found.some((w) => !seen.has(`${w.clipId}|${kindOf(w)}`));
}

/**
 * The highest whole number from `lowest` up to, but not including, `refused` that `accepts`, or
 * null when not even `lowest` is accepted. `refused` is a number already known not to be, and what
 * is asked about has a ceiling: above the first number that is refused, every number is. The
 * ceiling is found by halving, in about as many questions as `refused - lowest` has binary digits.
 */
export async function highestAccepted(
  lowest: number,
  refused: number,
  accepts: (n: number) => Promise<boolean>,
): Promise<number | null> {
  if (lowest >= refused || !(await accepts(lowest))) return null;
  let accepted = lowest;
  let above = refused;
  while (above - accepted > 1) {
    const middle = Math.floor((accepted + above) / 2);
    if (await accepts(middle)) accepted = middle;
    else above = middle;
  }
  return accepted;
}

/** What the video encoder said to the settings an export would give it. */
export type EncoderVerdict =
  | { accepted: true }
  | {
      accepted: false;
      /** The highest bitrate it does take with everything else as chosen, in bits per second. */
      limit: number | null;
      /** It would take the settings were the choice of encoder left to the browser. */
      acceleration: boolean;
    };

/** A bitrate as the dialog writes it: `200 Mbps`, `12.5 Mbps`. */
export const describeBitrate = (bits: number): string => `${Math.round(bits / 1e5) / 10} Mbps`;

/**
 * What the dialog says about settings the encoder refuses, and what to change: the ceiling on the
 * bitrate where there is one, the choice of encoder where that is what stands in the way.
 */
export function refusalNotice(
  verdict: Extract<EncoderVerdict, { accepted: false }>,
  asked: {
    codec: string;
    size: string;
    bitrate: number;
    hardware: 'no-preference' | 'prefer-hardware' | 'prefer-software';
  },
): string {
  if (verdict.limit !== null)
    return `${asked.codec} at ${asked.size} takes at most ${describeBitrate(verdict.limit)} in this browser. Lower the bitrate, or choose another codec.`;
  if (verdict.acceleration)
    return `This browser has no ${asked.hardware === 'prefer-software' ? 'software' : 'GPU'} encoder for ${asked.codec} at ${asked.size}. Set Acceleration to Automatic.`;
  return `This browser’s ${asked.codec} encoder does not take ${asked.size} at ${describeBitrate(asked.bitrate)}. Choose another codec, size or frame rate.`;
}

/** Why an export ended without a file, for the person whose it was. */
export function whyExportFailed(err: unknown): string {
  // Only a file that was picked is written as the export goes, and the browser has its own words for this.
  if ((err as { name?: string } | null)?.name === 'QuotaExceededError')
    return 'The disk you are saving to is full. Make room on it or choose another one, then export again.';
  return err instanceof Error && err.message ? err.message : 'The browser gave no reason.';
}
