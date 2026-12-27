import { describe, expect, it } from 'vitest';
import { describeRange } from '../src/features/export/range';

const at30 = { fpsNum: 30, fpsDen: 1 };
const say = (from: number | null, to: number | null, end: number, at = at30): string =>
  describeRange({ in: from, out: to }, { in: from ?? 0, out: to ?? end }, end, at);

describe('the marked range in the export dialog', () => {
  it('is said with how long the whole is', () => {
    expect(say(60, 120, 300)).toBe('In to out: 0:02 of 0:10');
    expect(say(60, null, 300)).toBe('From in to the end: 0:08 of 0:10');
    expect(say(null, 60, 300)).toBe('From the start to out: 0:02 of 0:10');
  });

  it('is counted in tenths where whole seconds would say too little', () => {
    expect(say(0, 69, 150)).toBe('In to out: 0:02.3 of 0:05.0');
    expect(say(0, 12, 3000)).toBe('In to out: 0:00.4 of 1:40.0');
    expect(say(0, 111, 360)).toBe('In to out: 0:03.7 of 0:12.0');
    expect(say(0, 2715, 3600)).toBe('In to out: 1:30 of 2:00');
    expect(say(0, 60, 180, { fpsNum: 30000, fpsDen: 1001 })).toBe('In to out: 0:02.0 of 0:06.0');
  });

  it('says so when it lies behind the end', () => {
    expect(describeRange({ in: 400, out: null }, null, 300, at30)).toBe(
      'What is marked lies after the end of the timeline.',
    );
  });
});
