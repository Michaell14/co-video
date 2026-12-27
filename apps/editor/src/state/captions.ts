/** The cues of a subtitle file as they go onto the timeline: over which frames, and on how many tracks. */
import { clipEnd, secondsToFrame, type Clip, type Cue, type Fps } from '@tandem/core';
import { titleSeen, type FrameShape } from '@tandem/engine';

/** Characters a second that can still be read. People speak slower than that. */
const READ = 25;
/** What is left free between two captions that are shown together, as a share of the frame's height. */
const BETWEEN = 0.01;

export interface PlacedCue {
  text: string;
  /** Frames of the timeline, `end` exclusive. */
  start: number;
  end: number;
  /** The track it goes on: 0 is the lowest of those the file gets. */
  lane: number;
}

/**
 * Two captions cannot stand on one track at a time, and a subtitle file may have them: a machine
 * writes each line until the next but one, and two people speak at once. A caption gives way to the
 * one that comes after it as long as it can still be read by then. Where it could not, or
 * where it goes on for longer than the other, the other goes on a track above: nothing of the file is lost.
 */
export function placeCues(cues: readonly Cue[], fps: Fps): PlacedCue[] {
  const placed: PlacedCue[] = [];
  /** The last caption of each track. */
  const last: PlacedCue[] = [];
  for (const [i, { text, ...cue }] of cues.entries()) {
    const start = secondsToFrame(cue.start, fps);
    const over = secondsToFrame(cue.end, fps);
    // One that is over before a frame is has none that is its own.
    if (over <= start && i + 1 < cues.length && secondsToFrame(cues[i + 1].start, fps) === start) continue;
    const end = Math.max(start + 1, over);
    if (last.some((c) => c.start === start && c.end === end && c.text === text)) continue;
    const under = last[0];
    if (under && under.end > start && under.end < end) {
      const left = start - under.start;
      const read = (left * fps.fpsDen) / fps.fpsNum >= under.text.length / READ;
      if (left > 0 && (read || under.end - start <= left)) under.end = start;
    }
    const free = last.findIndex((c) => c.end <= start);
    const lane = free < 0 ? last.length : free;
    placed.push((last[lane] = { text, start, end, lane }));
  }
  return placed;
}

/**
 * Puts captions that are shown at the same time above one another, each above those of the tracks
 * below its own. `lanes` has the clips of each track in order; what has nothing under it stays.
 */
export function stackCaptions(lanes: readonly (readonly Clip[])[], shape: FrameShape): Clip[] {
  const done: Clip[][] = [];
  for (const [i, lane] of lanes.entries()) {
    done.push(
      lane.map((clip) => {
        const under = done.flat().filter((c) => c.start < clipEnd(clip) && clipEnd(c) > clip.start);
        if (!i || !under.length) return clip;
        const top = Math.min(...under.map((c) => titleSeen(c, shape, 0).y0));
        const { y0, y1 } = titleSeen(clip, shape, 0);
        // Not out of the frame, however many there are.
        return { ...clip, y: clip.y + Math.max(top - BETWEEN - y1, -y0) };
      }),
    );
  }
  return done.flat();
}
