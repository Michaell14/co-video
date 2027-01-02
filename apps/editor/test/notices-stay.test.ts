/** Which of the notices on the screen stay when another one comes: see `ui/notices.ts`. */
import { describe, expect, it } from 'vitest';
import type { Toast } from '../src/ui/core';
import { staying, type Standing } from '../src/ui/notices';

let id = 0;
const notice = (text: string, init: Partial<Standing> = {}): Standing => ({
  id: ++id,
  kind: 'info',
  text,
  at: 0,
  ...init,
});
const offer = (label: string): Toast['action'] => ({ label, run: () => {} });
const left = (list: Standing[], next: Toast, pressed: number): string[] =>
  staying(list, next, pressed).map((t) => t.text);

describe('the notices beside a new one', () => {
  it('are the last that offers something, when somebody has gone on since', () => {
    const list = [
      notice('Cut 36 clips to the beat.', { at: 1, action: offer('Undo') }),
      notice('36 clips now fill the frame.', { at: 2 }),
      notice('36 pictures move slowly now.', { at: 3, action: offer('Play') }),
      notice('Snapping is off.', { at: 4 }),
    ];
    expect(left(list, notice('Cross Dissolve added to 35 clips.'), 5)).toEqual([
      '36 pictures move slowly now.',
    ]);
  });

  it('are all that came after the last press: one press may have several things said of it', () => {
    const list = [notice('That left a gap.', { at: 7 }), notice('Ada is here.', { at: 8 })];
    expect(left(list, notice('Ben is here.'), 6)).toEqual(['That left a gap.', 'Ada is here.']);
  });

  it('are also what went wrong and what is still going on, whatever was pressed', () => {
    const list = [
      notice('The file could not be read.', { kind: 'error' }),
      notice('Loading the sample…', { until: new Promise(() => {}) }),
      notice('Saved.'),
    ];
    expect(left(list, notice('Copied.'), 5)).toEqual(['The file could not be read.', 'Loading the sample…']);
  });

  it('are never the same offer twice, nor two words on one thing', () => {
    const list = [
      notice('That left a gap in the picture.', { at: 6, action: offer('Close gap') }),
      notice('Line 2 of 5', { at: 6, about: 'lines' }),
    ];
    const again = notice('That left a gap in the picture.', { action: offer('Close gap') });
    expect(left(list, again, 5)).toEqual(['Line 2 of 5']);
    expect(left(list, notice('Line 3 of 5', { about: 'lines' }), 5)).toEqual([
      'That left a gap in the picture.',
    ]);
  });
});
