/**
 * What is said of an import in which not all went well: one message for all of its files, however many
 * there are. It names each file, says in plain words what is the matter with it, and what to do about
 * it, once for all that have the same. It stays until it is closed (see `ImportReports`), because
 * whoever has chosen two hundred files needs the names for longer than a notice is up.
 */
import type { Asset, ID, OpenStep } from '@tandem/core';
import { Refusal, type RefusalKind } from '@tandem/engine';
import { decodeNotice, decoderGaps, missingShare, type DecoderGaps } from './fault';

/**
 * A file that was not taken. `captions`: one of captions, with none in it. `failed` is for one that
 * nobody foresaw, with what went wrong.
 */
export interface Refused {
  file: string;
  kind: RefusalKind | 'captions' | 'failed';
  format: string | null;
  cause?: string;
}

/** A file that was taken, and is not as it should be. */
export interface Flawed {
  asset: Pick<
    Asset,
    'name' | 'duration' | 'videoEnds' | 'audioEnds' | 'videoCodec' | 'audioCodec' | 'hasVideo'
  >;
  /** What of it this browser cannot decode. */
  undecodable: { picture: boolean; sound: boolean };
}

export interface ImportOutcome {
  /** How many files there were. */
  total: number;
  refused: readonly Refused[];
  flawed: readonly Flawed[];
  /** The file that this one was to take the place of, by its name: see “Replace media…”. */
  replacing?: string;
  /** The project the files were for, by its name, when it was left before the import came to its end. */
  left?: string;
}

/** Files that have the same the matter with them. */
export interface ReportGroup {
  names: string[];
  what: string;
  /** What to do about it, where there is something. */
  advice: string | null;
}

export interface ImportReport {
  id: number;
  title: string;
  /** Whether some of the files came in: where none did, the title says all there is of that. */
  partly: boolean;
  refused: ReportGroup[];
  /** Of files that are in the project all the same. */
  flawed: ReportGroup[];
  /** The project has been left: the message goes where the person goes, and names the project. */
  left: boolean;
}

export function refusalOf(file: string, err: unknown): Refused {
  if (err instanceof Refusal) return { file, kind: err.kind, format: err.format };
  return { file, kind: 'failed', format: null, cause: err instanceof Error ? err.message : undefined };
}

/** What a file in a format that browsers do not open is, by itself and among others. */
const FORMATS: Record<string, [one: string, many: string]> = {
  HEIC: ['A photo in Apple’s HEIC format', 'Photos in Apple’s HEIC format'],
  'camera raw': ['A camera raw photo', 'Camera raw photos'],
  TIFF: ['A TIFF picture', 'TIFF pictures'],
  Photoshop: ['A Photoshop file', 'Photoshop files'],
  AVI: ['An AVI video', 'AVI videos'],
  'Windows Media': ['A Windows Media file', 'Windows Media files'],
  Flash: ['A Flash video', 'Flash videos'],
  MPEG: ['An MPEG video', 'MPEG videos'],
  RealMedia: ['A RealMedia video', 'RealMedia videos'],
  MXF: ['An MXF video', 'MXF videos'],
  AIFF: ['An AIFF sound file', 'AIFF sound files'],
  AMR: ['An AMR sound file', 'AMR sound files'],
  CAF: ['A CAF sound file', 'CAF sound files'],
};

const them = (one: boolean): string => (one ? 'it' : 'them');

/** What can be done about a format, where converting it with some program is not the best answer. */
const FORMAT_ADVICE: Record<string, (one: boolean) => string> = {
  HEIC: (one) =>
    `Send ${them(one)} to this device as JPEG. New photos are JPEG if you choose on the iPhone: Settings, Camera, Formats, Most Compatible.`,
  'camera raw': (one) => `Export ${one ? 'it as a JPEG' : 'them as JPEGs'} from your photo program first.`,
  Photoshop: (one) => `Save ${them(one)} as PNG or JPEG first.`,
  MIDI: (one) => `Save ${them(one)} as WAV or MP3 with a music program first.`,
};

const CONVERT = {
  'video-format': 'MP4 first, for example with the free program HandBrake',
  'sound-format': 'WAV or MP3 first',
  'picture-format': 'JPEG or PNG first',
};

/** What is the matter with files that were refused for one reason, and what can be done. */
function wordsFor({ kind, format, cause }: Refused, one: boolean): Omit<ReportGroup, 'names'> {
  const again = `Copy ${them(one)} again from where ${one ? 'it' : 'they'} came from, then import the new ${one ? 'copy' : 'copies'}.`;
  switch (kind) {
    case 'video-format':
    case 'sound-format':
    case 'picture-format': {
      const [a, many] = FORMATS[format ?? ''] ?? ['A file', 'Files'];
      return {
        what:
          format === 'MIDI'
            ? `${one ? 'A MIDI file, which holds' : 'MIDI files, which hold'} notes and no sound.`
            : `${one ? a : many}, which most browsers cannot open.`,
        advice: FORMAT_ADVICE[format ?? '']?.(one) ?? `Convert ${them(one)} to ${CONVERT[kind]}.`,
      };
    }
    case 'other':
      return {
        what: one ? 'Not a video, a sound or a picture.' : 'Not videos, sounds or pictures.',
        advice:
          'These work: MP4, MOV, WebM and MKV; MP3, M4A, WAV and FLAC; JPEG, PNG, WebP, GIF and SVG; captions as SRT or VTT; looks as .cube.',
      };
    case 'look':
      return {
        what: `No 3D look-up table in ${them(one)}.`,
        advice: one
          ? 'Export the look as a 3D .cube file from the program it was made with.'
          : 'Export the looks as 3D .cube files from the program they were made with.',
      };
    case 'captions':
      return { what: `No captions in ${them(one)}.`, advice: 'Captions work as SRT or VTT files.' };
    case 'damaged':
      return { what: `Damaged, so ${one ? 'it' : 'they'} cannot be opened.`, advice: again };
    case 'cut':
      return {
        what: `Incomplete: the end is missing, and ${one ? 'it' : 'they'} cannot be opened without it.`,
        advice: again,
      };
    case 'empty':
      return { what: `Empty: there is nothing in ${them(one)}.`, advice: again };
    case 'unread':
      return {
        what: `Cannot be read: ${one ? 'it was moved or deleted, or it is a folder' : 'they were moved or deleted, or they are folders'}.`,
        advice: `Choose ${them(one)} again. Of a folder, choose the files in it.`,
      };
    case 'bare':
      return { what: `Neither a picture nor sound in ${them(one)}.`, advice: null };
    case 'failed':
      return { what: `Could not be opened${cause ? `: ${cause.replace(/\.$/, '')}` : ''}.`, advice: null };
  }
}

/** What people call the codecs that are met most among those a browser does not have. */
const CODECS: Record<string, string> = {
  hvc1: 'HEVC',
  hev1: 'HEVC',
  avc1: 'H.264',
  avc3: 'H.264',
  av01: 'AV1',
  apch: 'ProRes',
  apcn: 'ProRes',
  apcs: 'ProRes',
  apco: 'ProRes',
  ap4h: 'ProRes',
  'ac-3': 'Dolby Digital',
  'ec-3': 'Dolby Digital Plus',
};

/** A codec by that name, without the profile and the level that tell two files of one camera apart. */
const codecName = (codec: string | null): string | null =>
  codec && (CODECS[codec.split('.')[0]] ?? codec.split('.')[0]);

/** What there is to say of the parts of a file that this browser does not decode. */
function undecodedWords(
  { asset, undecodable }: Flawed,
  gaps: DecoderGaps,
  one: boolean,
): Omit<ReportGroup, 'names'> {
  const named = { videoCodec: codecName(asset.videoCodec), audioCodec: codecName(asset.audioCodec) };
  const gap = gaps[undecodable.picture ? 'picture' : 'sound'];
  const into = undecodable.picture ? 'MP4 with H.264' : asset.hasVideo ? 'MP4 with AAC sound' : 'WAV or MP3';
  return {
    what: `${decodeNotice(named, undecodable, gaps, one ? 'this file' : 'these files')}.`,
    advice:
      gap === 'insecure'
        ? 'Open the editor at an address that begins with https.'
        : gap === 'absent'
          ? 'Open the project in a current Chrome, Edge, Firefox or Safari.'
          : `Convert ${them(one)} to ${into}, or open the project in another browser. An export from this one leaves that part out.`,
  };
}

/** Bring those together of which the same is said, in the order in which the first of each came. */
function gathered<T>(
  all: readonly T[],
  same: (one: T) => string,
  name: (one: T) => string,
  words: (first: T, one: boolean) => Omit<ReportGroup, 'names'>,
): ReportGroup[] {
  const groups = new Map<string, T[]>();
  for (const x of all) {
    const key = same(x);
    const group = groups.get(key);
    if (group) group.push(x);
    else groups.set(key, [x]);
  }
  return Array.from(groups.values(), (group) => ({
    names: group.map(name),
    ...words(group[0], group.length === 1),
  }));
}

/** Where a file ends that was cut off, by its picture or its sound; null for one that is whole. */
function endsAt({ videoEnds, audioEnds }: Flawed['asset']): number | null {
  const ends = [videoEnds, audioEnds].filter((at) => at !== undefined);
  return ends.length ? Math.min(...ends) : null;
}

let reports = 0;

const files = (n: number): string => (n === 1 ? '1 file' : `${n} files`);

/** The heading: how many of how many came in. */
function titleOf({ total, refused, flawed, replacing, left }: ImportOutcome): string {
  if (replacing !== undefined) {
    const file = `“${replacing}”${left === undefined ? '' : ` in “${left}”`}`;
    return refused.length ? `${file} was not replaced` : `${file} was replaced, with a problem`;
  }
  const imported = left === undefined ? 'imported' : `imported into “${left}”`;
  if (refused.length === total)
    return total === 1 ? `The file was not ${imported}` : `None of the ${total} files was ${imported}`;
  if (refused.length) return `${total - refused.length} of ${total} files ${imported}`;
  if (total === 1) return `File ${imported}, with a problem`;
  return `${files(total)} ${imported}, ${flawed.length} with a problem`;
}

/** The message about an import, or null for one in which there is nothing to say about any file. */
export function reportOf(outcome: ImportOutcome, gaps: DecoderGaps = decoderGaps()): ImportReport | null {
  const { refused, flawed } = outcome;
  const incomplete = flawed.filter(({ asset }) => endsAt(asset) !== null);
  const undecoded = flawed.filter(({ undecodable }) => undecodable.picture || undecodable.sound);
  if (!refused.length && !incomplete.length && !undecoded.length) return null;
  return {
    id: ++reports,
    title: titleOf({
      ...outcome,
      flawed: flawed.filter((f) => incomplete.includes(f) || undecoded.includes(f)),
    }),
    partly: refused.length < outcome.total,
    left: outcome.left !== undefined,
    refused: gathered(
      refused,
      ({ kind, format, cause }) => `${kind} ${format} ${cause}`,
      ({ file }) => file,
      wordsFor,
    ),
    flawed: [
      ...gathered(
        incomplete,
        ({ asset }) => missingShare(asset.duration, endsAt(asset)!),
        ({ asset }) => asset.name,
        ({ asset }, one) => ({
          what: `Incomplete: ${missingShare(asset.duration, endsAt(asset)!)}.`,
          advice: `Clips are marked where ${one ? 'it ends' : 'they end'}. If you have a better copy, choose “Replace media…” from ${one ? 'its menu' : 'the menu of the file'} in the media pool.`,
        }),
      ),
      ...gathered(
        undecoded,
        (f) => undecodedWords(f, gaps, true).what,
        ({ asset }) => asset.name,
        (f, one) => undecodedWords(f, gaps, one),
      ),
    ],
  };
}

type Listener = () => void;

/** The messages that are up, the newest last. */
class Reports {
  private list: readonly ImportReport[] = [];
  private readonly listeners = new Set<Listener>();
  /** The imports that had a message, by the step to undo that each of them is. */
  private readonly told = new WeakSet<OpenStep>();
  /** The project whose files the messages are about. */
  private project: ID | null = null;

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  get = (): readonly ImportReport[] => this.list;

  private set(list: readonly ImportReport[]): void {
    this.list = list;
    for (const fn of Array.from(this.listeners)) fn();
  }

  /** Say what there is to say of an import, which is `step` in the history. Returns whether there was anything. */
  tell(outcome: ImportOutcome, step?: OpenStep): boolean {
    const report = reportOf(outcome);
    if (!report) return false;
    if (step) this.told.add(step);
    this.set([...this.list, report]);
    return true;
  }

  /** Whether an import had a message: it says how many files came in, and nobody else has to. */
  hasToldOf = (step: OpenStep): boolean => this.told.has(step);

  close(id: number): void {
    this.set(this.list.filter((r) => r.id !== id));
  }

  /**
   * A project is on the screen: what was said of the files of another is over. What came only after
   * that one had been left has not been read there, and stays until it is closed.
   */
  open(project: ID): void {
    if (this.project === project) return;
    this.project = project;
    if (this.list.length) this.set(this.list.filter((r) => r.left));
  }

  /** The project goes on under another id, and what is not closed yet goes along (see `moveDrafts`). */
  move(from: ID, to: ID): void {
    if (this.project === from) this.project = to;
  }
}

export const importReports = new Reports();
