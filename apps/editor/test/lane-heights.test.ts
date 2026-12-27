import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  DEFAULT_TRACK_HEIGHT,
  emptyProject,
  makeClip,
  makeTrack,
  type Edit,
  type Project,
  type Track,
} from '@tandem/core';
import { laneHeights, layoutLanes, suitsWindow } from '../src/features/timeline/layout';

/** Tracks as displayed, `V2 V1 A1 A2*`: a star is one without a clip, a number after a colon its height. */
function timeline(text: string): { project: Project; ids: string[] } {
  const tracks: Track[] = [];
  const edits: Edit[] = [];
  const words = text.split(' ');
  for (const word of words) {
    const [, kind, place, empty, height] = /^([VA])(\d+)(\*?)(?::(\d+))?$/.exec(word)!;
    const track = makeTrack(kind === 'V' ? 'video' : 'audio', Number(place) - 1);
    if (height) track.height = Number(height);
    tracks.push(track);
    edits.push({ op: 'addTrack', track });
    if (!empty) {
      const clip = makeClip(kind === 'V' ? 'video' : 'audio', track.id, { start: 0, duration: 30 });
      edits.push({ op: 'addClip', clip });
    }
  }
  return { project: applyEdits(emptyProject(), edits), ids: tracks.map((t) => t.id) };
}

const drawn = (text: string, body: number): number[] => {
  const { project, ids } = timeline(text);
  const heights = laneHeights(project, body);
  return ids.map((id) => heights[id]);
};

describe('the heights of the tracks', () => {
  it('suit the timeline of every usual window: the tracks of the sample are all in view', () => {
    const sample = 'V2 V1 A1 A2*';
    expect(drawn(sample, 166)).toEqual([42, 42, 34, 28]);
    expect(drawn(sample, 177)).toEqual([42, 42, 34, 28]);
    expect(drawn(sample, 227)).toEqual([60, 60, 48, 28]);
    expect(drawn(sample, 263)).toEqual([64, 64, 52, 52]);
    expect(drawn(sample, 336)).toEqual([84, 84, 68, 68]);
    for (const body of [166, 177, 227, 263, 336]) {
      const { project } = timeline(sample);
      const { lanes, height } = layoutLanes(project, laneHeights(project, body), body);
      // Nothing scrolls, so the wheel goes along the film.
      expect(height, `${body}`).toBeLessThanOrEqual(body);
      expect(lanes[3].top + lanes[3].height, `${body}`).toBeLessThanOrEqual(body);
    }
    // On the commonest small screen also with a clip on each.
    const { project } = timeline('V2 V1 A1 A2');
    expect(layoutLanes(project, laneHeights(project, 177), 177).height).toBeLessThanOrEqual(177);
  });

  it('give a new project all of the room, and not four stripes', () => {
    expect(drawn('V2* V1* A1* A2*', 227)).toEqual([54, 54, 44, 44]);
    expect(drawn('V2* V1* A1* A2*', 100)).toEqual([28, 28, 28, 28]);
  });

  it('leave a height somebody has given as it is, and share out the rest', () => {
    const [, set, ...others] = drawn('V2 V1:120 A1 A2*', 177);
    expect(set).toBe(120);
    expect(others).toEqual([34, 28]);
    expect(drawn('V2 V1:30 A1 A2*', 217)).toEqual([64, 30, 52, 42]);
  });

  it('go no lower than one can work with: many tracks scroll', () => {
    const many = 'V4 V3 V2 V1 A1 A2 A3 A4 A5 A6';
    expect(new Set(drawn(many, 227))).toEqual(new Set([42, 34]));
    const { project } = timeline(many);
    const { lanes, height } = layoutLanes(project, laneHeights(project, 227), 227);
    // And there is room under the last one to drop something below it.
    expect(height).toBeGreaterThan(lanes[9].top + lanes[9].height + 20);
  });

  it('go in steps of two pixels, never run over where they need not, and grow with the timeline', () => {
    for (const text of [
      'V2 V1 A1 A2*',
      'V2* V1* A1* A2*',
      'V1 A1',
      'V3* V2 V1 A1 A2* A3*',
      'V2 V1:90 A1 A2',
    ]) {
      const { project, ids } = timeline(text);
      let before = ids.map(() => 0);
      for (let body = 60; body < 700; body++) {
        const heights = laneHeights(project, body);
        const now = ids.map((id) => heights[id]);
        const where = `${text} in ${body}`;
        expect(Object.keys(heights).sort(), where).toEqual([...ids].sort());
        expect(
          now.filter((h) => h % 2),
          where,
        ).toEqual([]);
        now.forEach((h, i) => expect(h, where).toBeGreaterThanOrEqual(before[i]));
        if (now.some((h, i) => h > 28 && h !== project.tracks[ids[i]].height && h > 42))
          expect(layoutLanes(project, heights, body).height, where).toBeLessThanOrEqual(body);
        before = now;
      }
    }
  });

  it('stay where they were drawn while somebody holds the edge of a track, but for that track', () => {
    const { project, ids } = timeline('V2 V1 A1 A2*');
    const held = laneHeights(project, 177);
    const dragged = applyEdits(project, [{ op: 'updateTrack', id: ids[1], patch: { height: 110 } }]);
    const during = laneHeights(dragged, 177, null, held);
    expect(ids.map((id) => during[id])).toEqual([42, 110, 34, 28]);
    // Let go in a high timeline, the others settle on what is left.
    expect(laneHeights(dragged, 300)[ids[0]]).toBe(64);
    expect(laneHeights(dragged, 300, null, held)[ids[0]]).toBe(42);
  });

  it('are those of somebody who may only watch, where they have set some', () => {
    const { project, ids } = timeline('V2 V1:120 A1 A2*');
    const own = { [ids[0]]: 72, [ids[1]]: DEFAULT_TRACK_HEIGHT.video };
    const heights = laneHeights(project, 227, own);
    expect(heights[ids[0]]).toBe(72);
    // The usual height stands for none here too: it gives them the one that suits their window.
    expect(suitsWindow(project.tracks[ids[1]])).toBe(false);
    expect(suitsWindow(project.tracks[ids[1]], own)).toBe(true);
    expect(heights[ids[1]]).toBeLessThan(120);
  });
});
