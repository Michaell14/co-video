/**
 * What is heard of a project at one frame, worked out from the plan by following each voice through
 * its tracks and compound clips one at a time: which file, at which second of it, how loud, and how
 * far to the left or right. Two projects that give the same at every frame sound the same.
 */
import {
  animated,
  audioPlan,
  clipGainAt,
  dbToGain,
  fpsOf,
  piecesOf,
  sequenceEnd,
  sourceTimeAt,
  trackVolumeAt,
} from '../src';
import type { AudioPlan, AudioVoice, Clip, Project } from '../src';

export interface Heard {
  file: string;
  second: number;
  gain: number;
  /** Every place between left and right that it passes through on the way out, other than the middle. */
  pans: number[];
}

function follow(p: Project, plan: AudioPlan, voice: AudioVoice, frame: number): Heard | null {
  const fps = fpsOf(p.settings);
  const pans: number[] = [];
  let gain = 1;
  const through = (c: Clip): void => {
    gain *= clipGainAt(c, frame - c.start);
    pans.push(animated(c, 'pan', frame - c.start, c.pan));
  };
  through(voice.clip);
  let bus = plan.buses.find((b) => b.key === voice.bus);
  while (bus) {
    gain *= dbToGain(trackVolumeAt(bus.track, (frame - bus.by) / fps));
    pans.push(bus.track.pan);
    if (bus.into === null) break;
    const piece = piecesOf(plan, bus.into).find((s) => s.from <= frame && frame < s.to);
    if (!piece) return null;
    through(piece.clip);
    bus = plan.buses.find((b) => b.key === piece.into);
  }
  const second = sourceTimeAt(voice.clip, frame - voice.clip.start, p);
  const round = (x: number): number => Math.round(x * 1e6) / 1e6 + 0;
  if (gain < 1e-6) return null;
  return {
    file: voice.clip.assetId!,
    second: round(second),
    gain: round(gain),
    pans: pans.filter((x) => x !== 0).map(round),
  };
}

/** What is heard at `frame`, in an order that hangs on nothing but the sounds. */
export function heardAt(p: Project, frame: number): Heard[] {
  const plan = audioPlan(p);
  return plan.voices
    .filter((v) => v.from <= frame && frame < v.to)
    .map((v) => follow(p, plan, v, frame))
    .filter((h): h is Heard => h !== null)
    .sort((a, b) => a.second - b.second || a.gain - b.gain);
}

/** The first frame at which two projects do not sound the same, or null. */
export function differsAt(a: Project, b: Project, from = 0): number | null {
  const end = Math.max(sequenceEnd(a), sequenceEnd(b));
  for (let frame = from; frame <= end; frame++)
    if (JSON.stringify(heardAt(a, frame)) !== JSON.stringify(heardAt(b, frame))) return frame;
  return null;
}
