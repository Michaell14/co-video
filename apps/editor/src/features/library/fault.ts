/**
 * What is said of media this page cannot decode, wherever it is shown: on a card in the pool, in
 * the inspector, over the picture in the viewer and on a clip in the timeline. Only a decoder
 * that is there and refuses a file makes it a matter of the file and its codec. A page that has
 * no decoder at all is told what is really missing, so that nobody converts a file that is fine.
 */
import { formatClock, type Asset } from '@tandem/core';
import { decoderGap, type DecoderGap } from '@tandem/engine';
import type { DecodeFault } from '../timeline/mediaCache';
import type { LossKind } from '../timeline/pictureLoss';

type Part = 'picture' | 'sound';

/** What keeps this page from decoding any picture, and any sound: nothing, in most browsers. */
export type DecoderGaps = Record<Part, DecoderGap | null>;

export const decoderGaps = (): DecoderGaps => ({ picture: decoderGap('video'), sound: decoderGap('audio') });

/** The decoder a browser needs for each part of a file, as it is called in a sentence. */
const DECODER = { picture: 'video', sound: 'audio' } as const;

/**
 * Why `what` does not play here, in one sentence without its full stop. `what` is a file by its
 * name or a part of one; `decoder` is the kind of decoder it needs. The sentence is short enough
 * for the one line the viewer has: on an address that is neither HTTPS nor localhost the notice
 * above the editor says the rest.
 */
export function undecodable(what: string, decoder: string, gap: DecoderGap | null): string {
  if (gap === 'insecure') return `This page needs HTTPS to play ${what}`;
  if (gap === 'absent') return `This browser has no ${decoder} decoder to play ${what}`;
  return `This browser cannot decode ${what}`;
}

/**
 * Which part of the file cannot be decoded here. Where the file itself is refused, its codec is
 * named if the file names one: that is what someone needs to know to convert it, or to open the
 * project in a browser that has it. A picture and a sound that fail for different reasons get a
 * sentence each.
 */
export function decodeNotice(
  asset: Pick<Asset, 'videoCodec' | 'audioCodec'>,
  fault: DecodeFault,
  gaps: DecoderGaps = decoderGaps(),
  of = 'this file',
): string {
  const said = (parts: Part[]): string => {
    const gap = gaps[parts[0]];
    const what = `${parts.map((part) => `the ${part}`).join(gap ? ' and ' : ' or ')} of ${of}`;
    const line = undecodable(what, parts.map((part) => DECODER[part]).join(' or '), gap);
    const codecs = parts
      .map((part) => (part === 'picture' ? asset.videoCodec : asset.audioCodec))
      .filter(Boolean);
    return gap === null && codecs.length ? `${line} (${codecs.join(', ')})` : line;
  };
  const failed = (['picture', 'sound'] as const).filter((part) => fault[part]);
  const alike = failed.length > 1 && gaps.picture === gaps.sound;
  return (alike ? [failed] : failed.map((part) => [part])).map(said).join('. ');
}

/**
 * A file that was on this device, that no server has, and whose bytes are not to be had any more: it
 * was changed or moved while it was being imported, or the browser cleared its copy away.
 */
export const UNREADABLE = 'Media offline: its file can no longer be read. Relink it in the media pool';

/** The same on the chip of a clip in the timeline, where there is room for a word or two. */
export const faultChip = (gap: DecoderGap | null): string =>
  gap === 'insecure' ? 'Needs HTTPS' : gap === 'absent' ? 'No decoder' : 'Unsupported';

/** And in the words that follow a clip's name where the timeline is read out. */
export const faultSpoken = (decoder: string, gap: DecoderGap | null): string =>
  gap === 'insecure'
    ? 'needs HTTPS to play'
    : gap === 'absent'
      ? `no ${decoder} decoder in this browser`
      : 'cannot be decoded in this browser';

/**
 * Sound that is lost in part is another matter, and a lesser one: the clip plays, and is silent
 * where its file would not decode. That is said of the clip, once the preview has played it and
 * found out: a stretch that is missing with sound behind it, or everything from where the decoder
 * stopped. On the clip's mark in the timeline:
 */
export const soundLossChip = (lost: LossKind): string =>
  lost === 'stretch' ? 'Sound gap' : lost === 'rest' ? 'Sound stops' : 'No sound';

/**
 * In the words that follow the clip's name where the timeline is read out, with the time on the
 * timeline at which it falls silent where the preview could say (`at`, as it is read out). Of a file
 * that was cut off (`cut`) no decoder is to blame, and the sound is simply not there:
 */
export function soundLossSpoken(
  lost: LossKind,
  at: string | null = null,
  cut = false,
  within = false,
): string {
  if (cut) return incompleteSpoken('sound', lost, at, within);
  if (lost === 'stretch')
    return at
      ? `a stretch of its sound from ${at} could not be decoded`
      : 'a stretch of its sound could not be decoded';
  if (lost === 'all') return 'none of its sound could be decoded';
  return at ? `its sound stopped decoding at ${at}` : 'its sound stopped decoding part-way through';
}

/**
 * And in a sentence, where there is room for one. The clip is named where the sentence stands
 * beside more than one.
 */
export function soundLossNotice(lost: LossKind, name: string | null = null, cut = false): string {
  if (cut) return incompleteNotice('sound', lost, name);
  const clip = name ? `“${name}”` : 'this clip';
  if (lost === 'all') return `The sound of ${clip} could not be decoded.`;
  return lost === 'stretch'
    ? `A stretch of the sound of ${clip} could not be decoded and is silent.`
    : `The sound of ${clip} stopped decoding part-way through and is silent from there.`;
}

/**
 * The same three of a picture. What will not decode of one is damaged: a browser that cannot decode a
 * file at all says so of all of it (`undecodable`). The last good frame is held meanwhile, or nothing
 * is shown where there is none in front.
 */
export const pictureLossChip = (lost: LossKind): string =>
  lost === 'stretch' ? 'Picture gap' : lost === 'rest' ? 'Picture stops' : 'No picture';

export function pictureLossSpoken(lost: LossKind, at: string, cut: boolean, within = false): string {
  if (cut) return incompleteSpoken('picture', lost, at, within);
  if (lost === 'all') return `${within ? 'the file inside' : 'this part of its file'} is damaged, no picture`;
  return lost === 'stretch'
    ? `a stretch of its picture from ${at} is damaged`
    : `its picture is damaged from ${at} on`;
}

export function pictureLossNotice(lost: LossKind, name: string | null, cut: boolean): string {
  if (cut) return incompleteNotice('picture', lost, name);
  const clip = name ? `“${name}”` : 'this clip';
  if (lost === 'all') return `The part of the file that ${clip} shows is damaged and has no picture.`;
  return lost === 'stretch'
    ? `A stretch of the picture of ${clip} is damaged. The last good frame is held there.`
    : `The picture of ${clip} is damaged part-way through. The last good frame is held from there.`;
}

/**
 * Of a file that was cut off. A clip that plays it backwards comes to what there is of it only after a
 * while, so what it is without lies at its beginning. `within` is for a compound clip.
 */
function incompleteSpoken(part: Part, lost: LossKind, at: string | null, within: boolean): string {
  const file = `${within ? 'a file inside' : 'its file'} is incomplete`;
  if (lost === 'all') return `${file}, no ${part} for this part of it`;
  if (lost === 'stretch')
    return at ? `${file}, no ${part} from ${at} for a while` : `${file}, a gap in its ${part}`;
  return at ? `${file}, its ${part} ends at ${at}` : `${file}, its ${part} ends too early`;
}

function incompleteNotice(part: Part, lost: LossKind, name: string | null): string {
  const file = `The file of ${name ? `“${name}”` : 'this clip'} is incomplete`;
  if (lost === 'all')
    return `${file}, and the part this clip ${part === 'picture' ? 'shows' : 'plays'} is missing.`;
  if (lost === 'stretch') return `${file}: a stretch of its ${part} is missing.`;
  return part === 'picture'
    ? `${file}: its picture ends too early. Its last frame is held from there.`
    : `${file}: its sound ends too early. The clip is silent from there.`;
}

/** Of the picture and the sound of one shot, selected together, it is said once. */
export const incompleteBoth = (name: string | null): string =>
  `The file of ${name ? `“${name}”` : 'this clip'} is incomplete: it ends too early. Its last frame is held from there, without sound.`;

/** Of a compound clip, which has no file of its own, it is said of the one inside, by its name. */
export const lossInside = (part: Part, file: string, cut: boolean): string =>
  `“${file}” inside is ${cut ? 'incomplete' : 'damaged'}: a part of its ${part} is missing.`;

/** How much of something is missing, in the words one would use of it. */
const SHARES: readonly [atLeast: number, said: string][] = [
  [0.9, 'almost all of it'],
  [0.7, 'about three quarters of it'],
  [0.58, 'about two thirds of it'],
  [0.42, 'about half of it'],
  [0.29, 'about a third of it'],
  [0.17, 'about a quarter of it'],
  [0, 'the end of it'],
];

/** How much of a file is missing that was cut off, and from where on: `ends` is the second at which it ends. */
export function missingShare(duration: number, ends: number): string {
  const share = duration > 0 ? 1 - ends / duration : 1;
  const [, said] = SHARES.find(([atLeast]) => share >= atLeast) ?? SHARES[SHARES.length - 1];
  return `${said} is missing, from ${formatClock(Math.round(ends))} on`;
}

/**
 * On the card of a file in the pool, where something of the file itself is not as it should be: it was
 * cut off at the second `ends`, or the preview has come upon damage in its picture. Null for any other.
 */
export const fileNotice = (
  asset: Pick<Asset, 'duration'>,
  ends: number | null,
  damaged: boolean,
): string | null =>
  ends !== null
    ? `Incomplete: ${missingShare(asset.duration, ends)}`
    : damaged
      ? 'Damaged: a part of its picture is missing'
      : null;

/** Of the clips of a selection that is too large for a sentence about each of them. */
export const moreClips = (n: number): string => `The same goes for ${n} more of the selected clips.`;

/** What can be done about a file that is damaged or incomplete, by someone who may change the project. */
export const BETTER_COPY =
  'If you have a better copy of the file, choose “Replace media…” from its menu in the media pool.';
