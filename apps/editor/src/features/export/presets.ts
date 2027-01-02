/**
 * The cards at the top of the export dialog: what each of them sets, what it says of itself, and what
 * is said when this browser cannot write what a card promises.
 *
 * A card names everything it stands for, so that it gives the same export whatever was chosen before
 * it, and which card is lit is read off the settings themselves. Sizes go by the shorter side of the
 * frame: "1080p" is a 1080 wide picture when it stands upright.
 */
import type { CodecSupport, ExportContainer, ExportDynamicRange, ExportSettings } from '@tandem/engine';

import type { GifSide } from './gif';

export type Quality = 'low' | 'medium' | 'high' | 'max';
export type VideoCodec = ExportSettings['videoCodec'];
export type AudioCodec = ExportSettings['audioCodec'];

export interface Draft {
  container: ExportContainer;
  videoCodec: VideoCodec;
  audioCodec: AudioCodec;
  /** Output height; width follows the project aspect. */
  height: number;
  fps: string;
  quality: Quality;
  customMbps: number | null;
  audioKbps: number;
  range: 'all' | 'inout';
  dynamicRange: ExportDynamicRange;
  hardware: ExportSettings['hardwareAcceleration'];
  /** The longer side of a GIF. */
  gifSide: GifSide;
}

/** What a card is made for. */
export interface Subject {
  width: number;
  height: number;
  /** The dynamic range of the project itself. */
  native: ExportDynamicRange;
}

export interface Preset {
  id: string;
  label: string;
  hint: string;
  sets: Partial<Draft>;
}

const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2);

/** The longest side of a picture that every H.264 player and most encoders take: that of cinema 4K. */
const LONGEST = 4096;

/** The size an output of `height` has: that of the project, scaled, in the even numbers encoders want. */
export const sizeAt = (p: Pick<Subject, 'width' | 'height'>, height: number) => ({
  width: even((height * p.width) / p.height),
  height: even(height),
});

/** The output height at which the shorter side of the picture is `side`. */
export const heightFor = (p: Pick<Subject, 'width' | 'height'>, side: number): number =>
  p.width >= p.height ? side : even((side * p.height) / p.width);

/** The settings all cards with a picture have in common: what plays wherever video plays. */
const FILM = {
  container: 'mp4',
  videoCodec: 'avc',
  audioCodec: 'aac',
  audioKbps: 192,
  fps: 'project',
  customMbps: null,
} as const satisfies Partial<Draft>;

/**
 * The cards for a project, each with other settings than the ones before it. Where two come to the
 * same (a Full HD project is what "Web 1080p" makes of it), the first stands for both and says so.
 * `can` is what this browser can write into an MP4 at the size of the project, once that is known.
 */
export function presetsFor(p: Subject, can: CodecSupport | null = null): Preset[] {
  const short = Math.min(p.width, p.height);
  const side = (most: number) => Math.min(short, most);
  // Upscaled where the project is smaller, and never longer than what players take.
  const scale = Math.min(2160 / short, LONGEST / Math.max(p.width, p.height));
  // What is said to play everywhere has to be that: H.264 with AAC.
  const anywhere = !can || (can.video.includes('avc') && can.audio.includes('aac'));
  const web = side(1080);
  const all: Preset[] = [
    {
      id: 'match',
      label: 'Match project',
      hint: 'Project size and frame rate',
      sets: { ...FILM, height: p.height, quality: 'high', dynamicRange: p.native },
    },
    {
      id: 'web',
      label: `Web ${web}p`,
      hint: anywhere ? 'H.264 MP4, plays everywhere' : 'MP4 for websites',
      // What plays everywhere is 8-bit SDR, so an HDR timeline is tone-mapped for this one.
      sets: { ...FILM, height: heightFor(p, web), quality: 'high', dynamicRange: 'sdr' },
    },
    {
      id: '4k',
      label: '4K master',
      hint: 'High bitrate for archive / upload',
      sets: {
        ...FILM,
        audioKbps: 320,
        height: even(p.height * scale),
        quality: 'max',
        dynamicRange: p.native,
      },
    },
    {
      id: 'small',
      label: 'Small file',
      hint: `For sharing, ${side(720)}p MP4`,
      sets: {
        ...FILM,
        audioKbps: 128,
        height: heightFor(p, side(720)),
        quality: 'medium',
        dynamicRange: 'sdr',
      },
    },
  ];
  if (p.native !== 'sdr')
    all.push({
      id: 'hdr',
      label: 'HDR10',
      hint: '10-bit Rec.2100 PQ',
      sets: {
        ...FILM,
        videoCodec: 'hevc',
        audioKbps: 320,
        height: p.height,
        quality: 'max',
        dynamicRange: 'pq',
      },
    });
  // Small enough to send, where this browser can make one: a WAV is ten megabytes a minute.
  all.push(
    !can || can.audio.includes('aac')
      ? {
          id: 'audio',
          label: 'Audio only',
          hint: 'M4A, plays everywhere',
          sets: { container: 'm4a', audioCodec: 'aac', audioKbps: 192 },
        }
      : { id: 'audio', label: 'Audio only', hint: 'Uncompressed WAV', sets: { container: 'wav' } },
  );

  all.push({
    id: 'gif',
    label: 'GIF',
    hint: 'Short, without sound',
    sets: { container: 'gif', gifSide: 480 },
  });

  const out: Preset[] = [];
  for (const preset of all) {
    const twin = out.find((o) => gives(preset, o.sets));
    if (!twin) out.push(preset);
    else if (preset.id === 'web') twin.hint = anywhere ? 'MP4, plays everywhere' : 'Project size, MP4';
  }
  return out;
}

/** Whether `draft` is what the card sets: pressing it would change nothing. */
export const gives = (preset: Preset, draft: Partial<Draft>): boolean =>
  (Object.keys(preset.sets) as (keyof Draft)[]).every((key) => preset.sets[key] === draft[key]);

/**
 * The output heights that are offered: the usual sizes by the shorter side, the project's own, and the
 * one that is chosen, whatever it is.
 */
export const heightsFor = (p: Pick<Subject, 'width' | 'height'>, chosen: number): number[] =>
  [
    ...new Set([p.height, chosen, ...[480, 720, 1080, 1440, 2160, 4320].map((side) => heightFor(p, side))]),
  ].sort((a, b) => a - b);

/** What a film will hold, for whom it is asked whether that plays wherever video plays. */
export interface Outcome {
  container: ExportContainer;
  /** The picture has ten bits. That has never played everywhere, and an HDR export says so by its name. */
  hdr: boolean;
  /** The codecs, as the dialog names them. Of sound null when none is heard, of the picture when it has no encoder. */
  video: string | null;
  audio: string | null;
}

const PLAYERS = 'which some phones do not play';
const ELSEWHERE = 'Use Chrome on Windows or a Mac.';

/**
 * What to say when a file will not play wherever video plays, because this browser cannot write what that
 * takes: one line with what comes out instead, and the way out. Null when all is well, while that is not
 * known yet, and for a format that promises nothing of the kind. `here` is what the browser writes
 * into this format at this size, `usual` what it writes at the size of a web video.
 */
export function playsLess(
  film: Outcome,
  here: CodecSupport | null,
  usual: CodecSupport | null,
): string | null {
  if (!here || !usual || (film.container !== 'mp4' && film.container !== 'mov')) return null;
  const sound = film.audio !== null && !here.audio.includes('aac');
  const picture = !film.hdr && film.video !== null && !here.video.includes('avc');
  const large = picture && usual.video.includes('avc');
  if (large && !sound)
    return `This browser has no H.264 in this size: the picture becomes ${film.video}, ${PLAYERS}. Choose a smaller resolution.`;
  if (sound && picture)
    return `This browser has no H.264${large ? ' in this size' : ''} and no AAC: the file gets ${film.video} and ${film.audio}, ${PLAYERS}. ${ELSEWHERE}`;
  if (sound) return `This browser has no AAC: the sound becomes ${film.audio}, ${PLAYERS}. ${ELSEWHERE}`;
  if (picture)
    return `This browser has no H.264: the picture becomes ${film.video}, ${PLAYERS}. ${ELSEWHERE}`;
  return null;
}
