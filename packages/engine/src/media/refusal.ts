/**
 * Files that are no use to a project, and what they are instead. Browsers open few formats, and what
 * they say of the others is that something went wrong. So a file is looked at here by its first bytes:
 * whoever chose it is told what it is and what to do about it, and not only that it was not taken.
 */

export type RefusalKind =
  /** There is nothing in the file. */
  | 'empty'
  /** Its bytes are not to be had: it was moved or deleted, or it is a folder. */
  | 'unread'
  /** A video, a sound or a picture in a format that browsers do not open: see `Refusal.format`. */
  | 'video-format'
  | 'sound-format'
  | 'picture-format'
  /** No video, sound or picture at all, as far as can be told. */
  | 'other'
  /** A .cube file without a table for three colours, which is the one kind that is used here. */
  | 'look'
  /** It is what it says it is, and cannot be opened: what is in it is damaged. */
  | 'damaged'
  /** It breaks off before the part without which it cannot be opened. */
  | 'cut'
  /** It opens, and has neither a picture nor sound in it. */
  | 'bare';

const SAID: Record<RefusalKind, string> = {
  empty: 'is empty',
  unread: 'cannot be read',
  'video-format': 'is in a video format that browsers cannot open',
  'sound-format': 'is in a sound format that browsers cannot open',
  'picture-format': 'is in a picture format that browsers cannot open',
  other: 'is not a supported media type',
  look: 'has no 3D look-up table in it',
  damaged: 'is damaged or not a media file',
  cut: 'is incomplete, and cannot be opened without the end of it',
  bare: 'has no video or audio tracks',
};

/** Why `probeFile` did not take a file. */
export class Refusal extends Error {
  override readonly name = 'Refusal';
  constructor(
    readonly file: string,
    readonly kind: RefusalKind,
    /** What the format is called, for a kind that is about one. */
    readonly format: string | null = null,
  ) {
    super(`“${file}” ${SAID[kind]}${format ? ` (${format})` : ''}.`);
  }
}

type Format = [kind: RefusalKind, format: string];

const HEIC: Format = ['picture-format', 'HEIC'];
const RAW: Format = ['picture-format', 'camera raw'];

/** By the end of the name, for the formats whose first bytes say less, or that share them with others. */
const BY_NAME: [RegExp, Format][] = [
  [/\.(heic|heif|hif)$/i, HEIC],
  [/\.(cr2|cr3|crw|nef|nrw|arw|srf|sr2|raf|orf|rw2|pef|dng|3fr|iiq|x3f)$/i, RAW],
  [/\.tiff?$/i, ['picture-format', 'TIFF']],
  [/\.psd$/i, ['picture-format', 'Photoshop']],
  [/\.avi$/i, ['video-format', 'AVI']],
  [/\.(wmv|asf)$/i, ['video-format', 'Windows Media']],
  [/\.(flv|f4v)$/i, ['video-format', 'Flash']],
  [/\.(mpe?g|vob|m2p)$/i, ['video-format', 'MPEG']],
  [/\.(rm|rmvb)$/i, ['video-format', 'RealMedia']],
  [/\.mxf$/i, ['video-format', 'MXF']],
  [/\.wma$/i, ['sound-format', 'Windows Media']],
  [/\.(aiff?|aifc)$/i, ['sound-format', 'AIFF']],
  [/\.amr$/i, ['sound-format', 'AMR']],
  [/\.caf$/i, ['sound-format', 'CAF']],
  [/\.midi?$/i, ['sound-format', 'MIDI']],
];

/** The brands by which an ISO file says that it is one of Apple's photos. AVIF, a sibling, has its own. */
const HEIC_BRANDS = /^(?:heic|heix|heim|heis|hevc|hevx)$/;

const text = (head: Uint8Array, from: number, to: number): string =>
  String.fromCharCode(...head.subarray(from, to));

const starts = (head: Uint8Array, ...bytes: number[]): boolean => bytes.every((b, i) => head[i] === b);

/** The brands of an ISO file (MP4, QuickTime, HEIC, AVIF), the main one first. None for any other file. */
function brandsOf(head: Uint8Array): string[] {
  if (text(head, 4, 8) !== 'ftyp') return [];
  const size = new DataView(head.buffer, head.byteOffset).getUint32(0);
  const brands = [text(head, 8, 12)];
  for (let i = 16; i + 4 <= Math.min(size, head.length); i += 4) brands.push(text(head, i, i + 4));
  return brands;
}

/** What a file is by its first bytes, when that is a format browsers do not open. */
function shutTo(head: Uint8Array): Format | null {
  const at = (from: number, to: number): string => text(head, from, to);
  const brands = brandsOf(head);
  if (brands[0] === 'crx ') return RAW;
  if (brands.some((b) => HEIC_BRANDS.test(b)) && !brands.some((b) => /^avi[fs]$/.test(b))) return HEIC;
  if (at(0, 4) === 'RIFF' && at(8, 11) === 'AVI') return ['video-format', 'AVI'];
  if (starts(head, 0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11)) return ['video-format', 'Windows Media'];
  if (at(0, 3) === 'FLV') return ['video-format', 'Flash'];
  if (starts(head, 0, 0, 1, 0xba)) return ['video-format', 'MPEG'];
  if (at(0, 4) === '.RMF') return ['video-format', 'RealMedia'];
  if (starts(head, 0x06, 0x0e, 0x2b, 0x34)) return ['video-format', 'MXF'];
  if (at(0, 4) === 'FORM' && /^AIF[FC]$/.test(at(8, 12))) return ['sound-format', 'AIFF'];
  if (at(0, 5) === '#!AMR') return ['sound-format', 'AMR'];
  if (at(0, 4) === 'caff') return ['sound-format', 'CAF'];
  if (at(0, 4) === 'MThd') return ['sound-format', 'MIDI'];
  if (at(0, 4) === '8BPS') return ['picture-format', 'Photoshop'];
  if (starts(head, 0x49, 0x49, 0x2a, 0) || starts(head, 0x4d, 0x4d, 0, 0x2a))
    return ['picture-format', 'TIFF'];
  return null;
}

/** Whether a file is, by its first bytes, a still or something that plays, in a format that browsers open. */
function openTo(head: Uint8Array): 'image' | 'video' | null {
  const at = (from: number, to: number): string => text(head, from, to);
  if (starts(head, 0xff, 0xd8, 0xff) || starts(head, 0x89, 0x50, 0x4e, 0x47) || at(0, 4) === 'GIF8')
    return 'image';
  if (at(0, 4) === 'RIFF' && at(8, 12) === 'WEBP') return 'image';
  const [brand] = brandsOf(head);
  if (brand) return /^avi[fs]$/.test(brand) ? 'image' : 'video';
  if (starts(head, 0x1a, 0x45, 0xdf, 0xa3) || at(0, 4) === 'OggS' || at(0, 4) === 'fLaC') return 'video';
  if ((at(0, 4) === 'RIFF' && at(8, 12) === 'WAVE') || at(0, 3) === 'ID3') return 'video';
  // A transport stream begins each of its packets with the same byte.
  return head[0] === 0x47 && head[188] === 0x47 ? 'video' : null;
}

/** The start of a file, as much as tells what it is. */
const HEAD = 256;

/**
 * What a file is, going by its first bytes: `image` or `video` (anything that plays, sound by itself
 * included) when browsers open it, and null when the bytes do not say, which leaves its name. The
 * bytes count for more than the name, which people change, and which a messenger can leave as it was
 * after it has made a JPEG of the photo. Throws a `Refusal` for a file that is empty, that cannot be
 * read, or that is in a format browsers do not open.
 */
export async function sniff(file: File): Promise<'image' | 'video' | null> {
  let head: Uint8Array;
  try {
    // A folder that was dropped has no size to go by. It cannot be read either.
    head = new Uint8Array(await file.slice(0, HEAD).arrayBuffer());
    if (!file.size) await file.arrayBuffer();
  } catch {
    throw new Refusal(file.name, 'unread');
  }
  if (!head.length) throw new Refusal(file.name, 'empty');
  const named = BY_NAME.find(([name]) => name.test(file.name))?.[1];
  const seen = shutTo(head);
  // A camera's raw file is a TIFF, and says which one it is by its name only.
  if (seen) throw new Refusal(file.name, ...(seen[1] === 'TIFF' && named === RAW ? RAW : seen));
  const open = openTo(head);
  if (open) return open;
  if (named) throw new Refusal(file.name, ...named);
  if (/^image\/hei[cf]\b/.test(file.type)) throw new Refusal(file.name, ...HEIC);
  return null;
}
