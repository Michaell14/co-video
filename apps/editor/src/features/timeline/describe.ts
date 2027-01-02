/** What the timeline says about its clips to someone who cannot see them. */
import {
  clipEnd,
  displayTracks,
  doubtsOf,
  emptyProject,
  formatTimecode,
  MAIN,
  MAIN_NAME,
  sequenceOf,
  speedRange,
  trackLabel,
  type Clip,
  type ClipType,
  type ID,
  type Project,
} from '@tandem/core';
import type { DecoderGap } from '@tandem/engine';
import type { Arrival } from '../../session/arriving';
import { faultSpoken, pictureLossSpoken, soundLossSpoken } from '../library/fault';
import { crossfadeOf, crossfadeSpoken, secondsSpoken } from '../../state/crossfades';
import { ducks } from '../../state/ducking';
import type { Gap } from '../../state/gaps';
import { hides } from '../../state/hiding';
import { driftOf, driftSpoken } from '../../state/inSync';
import { some } from '../../state/works';
import { compoundFacts, STATE_SPOKEN, type CompoundFacts } from './compoundChips';
import type { PictureGap } from './pictureLoss';
import type { SoundGap } from './soundLoss';

/** A frame as it is read out: minutes, seconds and frames, with hours only when there are any. */
export function spokenTime(frame: number, settings: Project['settings']): string {
  const [hours, minutes, seconds, frames] = formatTimecode(frame, settings).split(/[:;]/);
  const head = Number(hours) > 0 ? `${Number(hours)}:${minutes}` : `${Number(minutes)}`;
  return `${head}:${seconds}.${frames}`;
}

/** What a track is called when it is read out: its place, and the name somebody has given it. */
export const trackSays = (label: string, name: string): string => (name ? `${label} ${name}` : label);

/** What each kind of clip is called, wherever its kind is said. */
export const KIND_NAME: Record<ClipType, string> = {
  video: 'Video',
  image: 'Image',
  audio: 'Audio',
  text: 'Title',
  shape: 'Shape',
  solid: 'Solid colour',
  adjustment: 'Adjustment layer',
};

/**
 * The name a clip goes by: what a title says, else the name of its media, else what kind it is. A
 * compound clip goes by that of the sequence it shows, which only the project it is in knows (see
 * `compoundFacts`).
 */
export function clipName(clip: Clip): string {
  const said = clip.type === 'text' && clip.text ? clip.text.content.replace(/\s+/g, ' ').trim() : clip.name;
  return said || KIND_NAME[clip.type];
}

/**
 * A steady speed for the chip on a clip: "150%". One that is a hair beside normal says so, as the speed
 * of a recorder does that was matched to a camera: "100.04%".
 */
export const steadySpeed = (speed: number): string =>
  `${+(speed * 100).toFixed(Math.abs(speed - 1) < 0.01 ? 2 : 0)}%`;

/**
 * The slowest and the fastest a clip on a speed ramp plays over the stretch it shows, as it is
 * said and written: "40% to 500%", or one figure for a ramp that is level there.
 */
export function rampSpeeds(clip: Clip, settings: Project['settings']): string {
  // Of a project, the clip's clock asks for nothing but the frame rate.
  const { lo, hi } = speedRange(clip, emptyProject(settings));
  const [slowest, fastest] = [Math.round(lo * 100), Math.round(hi * 100)];
  return slowest === fastest ? `${slowest}%` : `${slowest}% to ${fastest}%`;
}

/** What is wrong with a clip, in the words that follow its name: nothing, for most clips. */
export interface ClipTrouble {
  /** Its media cannot be had, on this device or from the server. */
  offline?: boolean;
  /** Somebody else is sending its media at this moment, or that of a clip inside it. */
  arrival?: Arrival | null;
  /** Its picture, or its sound, cannot be decoded on this page. */
  undecodable?: boolean;
  /** What keeps the page from decoding any picture, or any sound, where that is why. */
  gap?: DecoderGap | null;
  /** The preview played it without a part of its sound, which would not decode, from `frame` on. */
  soundLost?: Pick<SoundGap, 'lost' | 'frame' | 'cut'> | null;
  /** Its file is without a part of its picture, from `from` on. */
  pictureLost?: Pick<PictureGap, 'lost' | 'from' | 'cut'> | null;
  /** It shares frames with another clip of its track. */
  overlapping?: boolean;
  /** By how many frames it is out of sync with its picture or its sound (see `driftOf`). */
  drift?: number;
  /** It was pulled out beyond what was looked through to take its shaking out. */
  partSteady?: boolean;
  /** The transition into it repeats frames (see `transitionRepeats`). */
  repeats?: boolean;
}

/** What is said of the sound of a clip besides what is wrong with it. */
export interface ClipSound {
  /** The crossfade at its head, in the words of `crossfadeSpoken`. */
  crossfade?: string | null;
  /** Its track goes down while somebody speaks. */
  ducked?: boolean;
}

/**
 * A clip in words: its name, its track and the time it takes up, the ramp its speed is on, and
 * anything wrong with it. Of a compound clip (`compound`) also that it is one, and what there is
 * to say of what it shows.
 */
export function describeClip(
  clip: Clip,
  track: string,
  settings: Project['settings'],
  trouble: ClipTrouble = {},
  compound: CompoundFacts | null = null,
  sound: ClipSound = {},
): string {
  const parts = [
    ...(compound ? [compound.name, 'compound clip'] : [clipName(clip)]),
    track,
    `${spokenTime(clip.start, settings)} to ${spokenTime(clipEnd(clip), settings)}`,
  ];
  if (clip.ramp && !clip.freeze) parts.push(`speed ramp ${rampSpeeds(clip, settings)}`);
  if (sound.crossfade) parts.push(sound.crossfade);
  if (sound.ducked) parts.push('goes down while somebody speaks');
  if (hides(clip)) parts.push('something is hidden in it');
  const doubts = doubtsOf(clip).length;
  if (doubts) parts.push(`its way is to be checked in ${some(doubts, 'place', 'places')}`);
  if (trouble.partSteady) parts.push('a part of it is not steadied yet');
  if (!clip.enabled) parts.push('disabled');
  if (compound && compound.state !== 'ok') parts.push(STATE_SPOKEN[compound.state]);
  if (compound?.part) parts.push(`part of it is not ${clip.type === 'audio' ? 'heard' : 'shown'}`);
  if (trouble.offline && compound?.state !== 'missing') parts.push('media offline');
  // Without how far it has got: the name of a clip is not to change with every second.
  if (trouble.arrival) parts.push(`${trouble.arrival.who} is uploading its media`);
  if (trouble.undecodable) {
    parts.push(faultSpoken(clip.type === 'audio' ? 'audio' : 'video', trouble.gap ?? null));
  }
  if (trouble.pictureLost) {
    const { lost, from, cut } = trouble.pictureLost;
    parts.push(pictureLossSpoken(lost, spokenTime(from, settings), cut, !!compound));
  }
  if (trouble.soundLost) {
    const { lost, frame, cut } = trouble.soundLost;
    parts.push(soundLossSpoken(lost, frame === null ? null : spokenTime(frame, settings), cut, !!compound));
  }
  if (compound?.silent) parts.push('silent at this speed');
  if (compound?.unheard) parts.push('the sound inside is not heard');
  if (trouble.overlapping) parts.push('overlaps another clip');
  if (trouble.drift) parts.push(`out of sync, ${driftSpoken(clip, trouble.drift)}`);
  if (trouble.repeats) parts.push('its transition repeats frames');
  if (compound && compound.uses > 1) parts.push(`shown by ${compound.uses} clips`);
  return parts.join(', ');
}

/**
 * Which timeline is open, in words, for when that changes. `way` is the compound clips that were
 * open before, one inside the other: where any of them has been deleted under the person working in
 * there, a notice says so and says where they are now, and there is nothing to add to it.
 */
export function describePlace(p: Project, way: readonly ID[]): string {
  if (way.some((seq) => !sequenceOf(p, seq))) return '';
  return p.seq === MAIN ? MAIN_NAME : `Inside “${sequenceOf(p, p.seq)?.name ?? 'a compound clip'}”`;
}

/** A gap that was just selected, in words, with what can be done about it. */
export function describeGap(p: Project, gap: Gap): string {
  const track = p.tracks[gap.trackId];
  const on = track ? ` on ${trackLabel(p, track)}` : '';
  const from = spokenTime(gap.start, p.settings);
  return `Gap${on}, ${from} to ${spokenTime(gap.end, p.settings)}. Delete closes it.`;
}

/**
 * The transition or crossfade that was just selected, in words, with what can be done about it. No
 * clip is selected then, and saying only that would hide what has just been made. Null once it is gone.
 */
export function describeTransition(p: Project, { clipId, side }: { clipId: ID; side: 'in' | 'out' }) {
  const clip = p.clips[clipId];
  const t = clip && (side === 'in' ? clip.transIn : clip.transOut);
  if (!t) return null;
  const track = p.tracks[clip.trackId];
  const crossfade = clip.type === 'audio' ? crossfadeOf(p, clipId) : null;
  const what = crossfade
    ? crossfadeSpoken(crossfade, p.settings)
    : `transition of ${secondsSpoken(t.duration, p.settings)} at its ${side === 'in' ? 'start' : 'end'}`;
  return `Selected on ${clipName(clip)}, ${track ? trackLabel(p, track) : ''}: ${what}. Delete removes it.`;
}

/**
 * The selection in words, for when it changes without anything on screen being pointed at. One
 * clip is described; so is a clip selected together with what it is linked to, which is one thing
 * to whoever selected it. Anything else is counted.
 */
export function describeSelection(p: Project, ids: readonly ID[]): string {
  const order = new Map(displayTracks(p).map((t, i) => [t.id, i]));
  const clips = ids
    .map((id) => p.clips[id])
    .filter((c): c is Clip => !!c)
    .sort((a, b) => (order.get(a.trackId) ?? 0) - (order.get(b.trackId) ?? 0) || a.start - b.start);
  if (!clips.length) return 'No clip selected';
  const [first] = clips;
  const group = first.linkId !== null && clips.every((c) => c.linkId === first.linkId);
  if (clips.length > 1 && !group) return `${clips.length} clips selected`;
  const track = p.tracks[first.trackId];
  const crossfade = crossfadeOf(p, first.id);
  const said = describeClip(
    first,
    track ? trackLabel(p, track) : '',
    p.settings,
    { drift: driftOf(p, first)?.frames },
    compoundFacts(p, first),
    {
      crossfade: crossfade && crossfadeSpoken(crossfade, p.settings),
      ducked: first.type === 'audio' && ducks(track),
    },
  );
  const linked = clips.length - 1;
  return linked ? `${said}, with ${linked === 1 ? 'its linked clip' : `${linked} linked clips`}` : said;
}
