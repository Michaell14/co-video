/**
 * What saving a project costs. Every save writes every clip there is, so what is done for each clip
 * on the way to the file is what a large project waits for.
 */
import { describe, expect, it } from 'vitest';
import { type Project, makeClip, makeTrack, projectOf, serializeProject } from '../src';
import type { Clip, ID, Track } from '../src';
import { counting } from './helpers';

/** A project of `count` clips on six tracks, none of them a compound clip. */
function plain(count: number): Project {
  const tracks: Record<ID, Track> = {};
  const clips: Record<ID, Clip> = {};
  for (let i = 0; i < 6; i++)
    tracks[`t${i}`] = { ...makeTrack(i < 3 ? 'video' : 'audio', i % 3), id: `t${i}` };
  for (let i = 0; i < count; i++) {
    const id = `clip${String(i).padStart(6, '0')}`;
    const init = { id, name: `Take ${i}`, start: i * 10, duration: 10, sourceIn: i / 7 };
    clips[id] = makeClip(i % 6 < 3 ? 'video' : 'audio', `t${i % 6}`, init);
  }
  return projectOf({ tracks, clips });
}

describe('saving a large project without compound clips', () => {
  it('looks at each field of a clip twice at the most, however many clips there are', () => {
    for (const count of [500, 4000]) {
      const p = plain(count);
      const { project, looks } = counting(p);
      expect(serializeProject(project)).toBe(serializeProject(p));
      // Its id, whether it is a compound clip, which layout its fields take to be read (`schema.ts`
      // has entries for some of them), and its fields as they are written.
      const fields = Object.keys(Object.values(p.clips)[0]).length;
      expect(looks()).toBeLessThanOrEqual(count * (2 * fields + 2));
    }
  });

  it('takes no more than twice the work of writing the clips as they are', () => {
    // Both are read in processor time, which leaves out what else the machine does, and one right
    // after the other: a machine that is slow for one is slow for the other. Of fifteen rounds the
    // third lowest counts, for whatever gets in the way of a run makes it slower. It is about 1.7.
    const p = plain(20_000);
    const used = (work: () => unknown): number => {
      const { user, system } = process.cpuUsage();
      work();
      const { user: u, system: s } = process.cpuUsage();
      return u + s - user - system;
    };
    const asTheyAre = (): string => JSON.stringify(p.clips);
    const saved = (): string => serializeProject(p);
    for (let i = 0; i < 3; i++) used(asTheyAre) + used(saved);
    const ratios: number[] = [];
    for (let round = 0; round < 15; round++) {
      const before = used(asTheyAre);
      const took = used(saved);
      ratios.push((2 * took) / (before + used(asTheyAre)));
    }
    ratios.sort((a, b) => a - b);
    expect(ratios[2]).toBeLessThan(2);
  });
});
