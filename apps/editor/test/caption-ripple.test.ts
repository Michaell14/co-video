import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  clipEnd,
  clipsOnTrack,
  emptyProject,
  makeClip,
  makeTrack,
  type Clip,
  type Edit,
  type Project,
} from '@tandem/core';
import { closeBlack } from '../src/features/export/blackRepairs';
import { insertMove } from '../src/features/timeline/moves';
import { captionsGone, withCaptions } from '../src/state/captionRipple';
import {
  closeGapOn,
  openGapAt,
  rippleDeleteClips,
  rippleTrimToFrame,
  trimEdge,
  type RippleSpan,
} from '../src/state/edits';
import { withMarkers } from '../src/state/follow';
import { speedEdits, speedGesture, speedRippleEdits, speedStepped } from '../src/state/timing';

const SHOT = 180;

/** Three shots of six seconds with their sound, and captions of 39 frames, one every 45, over all of it. */
function film({ name = 'Captions', every = 45, long = 39, count = 12 } = {}) {
  const [v1, a1, words] = [makeTrack('video', 0), makeTrack('audio', 0), makeTrack('video', 1)];
  const asset = { ...ASSET_DEFAULTS, id: 'file', name: 'talk.mp4', kind: 'video' as const, duration: 60 };
  const shots = [0, 1, 2].flatMap((i) =>
    ([v1, a1] as const).map((t) =>
      makeClip(t.kind === 'audio' ? 'audio' : 'video', t.id, {
        id: `${t.kind}${i}`,
        assetId: 'file',
        start: i * SHOT,
        duration: SHOT,
        sourceIn: 10 + i * 10,
        linkId: `pair${i}`,
      }),
    ),
  );
  const captions = Array.from({ length: count }, (_, i) =>
    makeClip('text', words.id, { id: `c${i}`, start: i * every, duration: long }),
  );
  const p = applyEdits(emptyProject(), [
    ...[v1, a1, { ...words, name }].map((track): Edit => ({ op: 'addTrack', track })),
    { op: 'addAsset', asset },
    ...[...shots, ...captions].map((clip): Edit => ({ op: 'addClip', clip })),
  ]);
  return { p, words: words.id, v1: v1.id };
}

const shown = (p: Project, track: string): string =>
  clipsOnTrack(p, track)
    .map((c) => `${c.id}@${c.start}-${clipEnd(c)}`)
    .join(' ');
const done = (p: Project, r: { edits: Edit[]; spans: RippleSpan[] }): Project =>
  applyEdits(p, withMarkers(p, r));

describe('captions under an edit that ripples', () => {
  it('stay on their shots when one goes, and those over it go with it', () => {
    const { p, words } = film();
    const after = done(p, rippleDeleteClips(p, ['video1', 'audio1']));
    expect(shown(after, words)).toBe(
      'c0@0-39 c1@45-84 c2@90-129 c3@135-174 c8@180-219 c9@225-264 c10@270-309 c11@315-354',
    );
    expect(captionsGone(p, after).map((c) => c.id)).toEqual(['c4', 'c5', 'c6', 'c7']);
  });

  it('keep what is left of them at a cut, as long as it can be seen', () => {
    // 60 frames, without a pause: c1 is over 60-120, c2 over 120-180.
    const { p, words } = film({ every: 60, long: 60, count: 9 });
    const cut = (edge: 'start' | 'end', at: number) => {
      const after = done(p, rippleTrimToFrame(p, ['video1', 'audio1'], edge, at));
      return shown(after, words).split(' ').slice(2, 6).join(' ');
    };
    expect(cut('start', 200)).toBe('c2@120-180 c3@180-220 c4@220-280 c5@280-340');
    // Ten frames are over before anybody has read a word.
    expect(cut('start', 230)).toBe('c2@120-180 c4@190-250 c5@250-310 c6@310-370');
    expect(cut('end', 320)).toBe('c2@120-180 c3@180-240 c4@240-300 c5@300-320');
    expect(cut('end', 310)).toBe('c2@120-180 c3@180-240 c4@240-300 c6@310-370');
  });

  it('stay on the last words of a shot that is parted in its middle', () => {
    // c5 is over 300-360 and ends with the second shot.
    const { p, words } = film({ every: 60, long: 60, count: 9 });
    expect(shown(done(p, openGapAt(p, 200, 30, [p.clips.video1.trackId])), words)).toBe(
      'c0@0-60 c1@60-120 c2@120-180 c3@180-240 c4@270-330 c5@330-390 c6@390-450 c7@450-510 c8@510-570',
    );
  });

  it('come along with a trim by hand and with a gap that is closed', () => {
    const { p, words, v1 } = film();
    const trimmed = done(p, trimEdge(p, ['video0', 'audio0'], 'end', -30, true));
    expect(shown(trimmed, words)).toContain('c2@90-129 c3@135-150 c4@150-189 c5@195-234');
    const gap = applyEdits(p, [
      { op: 'removeClip', id: 'video1' },
      { op: 'removeClip', id: 'audio1' },
    ]);
    const closed = done(gap, closeGapOn(gap, v1, 200));
    expect(shown(closed, words)).toContain('c3@135-174 c8@180-219');
    // Black under words is black, and closing it is not held up by them.
    expect(shown(done(gap, closeBlack(gap, { start: 180, end: 360 })), words)).toBe(shown(closed, words));
  });

  it('are shown for as long as their words take at another speed', () => {
    const { p, words } = film();
    const at = (speed: number) => shown(done(p, speedRippleEdits(p, ['video1', 'audio1'], speed)), words);
    expect(at(2)).toContain('c3@135-174 c4@180-200 c5@203-222 c6@225-245 c7@248-267 c8@270-309');
    expect(at(0.5)).toContain('c3@135-174 c4@180-258 c5@270-348 c6@360-438 c7@450-528 c8@540-579');
  });

  it('are as they were when the speed is dragged there and back', () => {
    const { p, words } = film();
    let now = p;
    let g = speedGesture(null, p, ['video1', 'audio1'], { ripple: true });
    const step = (speed: number) => {
      const next = speedGesture(g, now, ['video1', 'audio1'], { ripple: true });
      expect(next).toBe(g);
      now = applyEdits(now, speedEdits(g, now, { speed }));
      g = speedStepped(g, now, { speed });
    };
    for (const speed of [1.3, 7.7, 0.31, 2]) step(speed);
    expect(shown(now, words)).toBe(shown(done(p, speedRippleEdits(p, ['video1', 'audio1'], 2)), words));
    step(1);
    expect(shown(now, words)).toBe(shown(p, words));
  });

  it('go along with a shot that is put in another place', () => {
    const { p, words } = film();
    const placements = (['video0', 'audio0'] as const).map((id) => ({
      id,
      trackId: p.clips[id].trackId,
      start: SHOT,
    }));
    expect(shown(done(p, insertMove(p, placements, 2 * SHOT)), words)).toBe(
      'c4@0-39 c5@45-84 c6@90-129 c7@135-174 c0@180-219 c1@225-264 c2@270-309 c3@315-354 ' +
        'c8@360-399 c9@405-444 c10@450-489 c11@495-534',
    );
  });

  it('do not close up behind one of their own that is deleted, nor keep another from closing up', () => {
    const { p, words } = film();
    const after = done(p, rippleDeleteClips(p, ['c4']));
    expect(shown(after, words)).toBe(shown(p, words).replace('c4@180-219 ', ''));
    expect(shown(done(after, closeGapOn(after, words, 200)), words)).toContain(
      'c3@135-174 c5@174-213 c6@219',
    );
  });

  it('are left alone on a locked track, and titles go by the room there is, as before', () => {
    const { p, words } = film();
    const locked = applyEdits(p, [{ op: 'updateTrack', id: words, patch: { locked: true } }]);
    expect(shown(done(locked, rippleDeleteClips(locked, ['video1', 'audio1'])), words)).toBe(shown(p, words));
    const titles = film({ name: 'Titles' });
    const r = rippleDeleteClips(titles.p, ['video1', 'audio1']);
    expect(withCaptions(titles.p, r.edits, r.spans)).toBe(r.edits);
  });

  it('never lie over one another, and stay on the pictures they were over', () => {
    let seed = 7;
    const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 400; round++) {
      const long = 10 + random(50);
      const { p, words } = film({ long, every: long + random(9), count: 9 + random(20) });
      const i = random(3);
      const ids = [`video${i}`, `audio${i}`];
      const at = i * SHOT + 1 + random(SHOT - 2);
      const r = [
        () => rippleDeleteClips(p, ids),
        () => rippleTrimToFrame(p, ids, random(2) ? 'start' : 'end', at),
        () => speedRippleEdits(p, ids, [0.4, 0.7, 1.5, 3.1][random(4)]),
        () => trimEdge(p, ids, random(2) ? 'start' : 'end', random(120) - 60, true),
      ][random(4)]();
      if (r.refused) continue;
      const after = done(p, r);
      const list = clipsOnTrack(after, words);
      list.forEach((c, n) => {
        expect(c.duration).toBeGreaterThan(0);
        if (n) expect(c.start, `round ${round}`).toBeGreaterThanOrEqual(clipEnd(list[n - 1]));
      });
      const second = (q: Project, frame: number): string | null => {
        const on = clipsOnTrack(q, q.clips.video0?.trackId ?? q.clips.video1.trackId).find(
          (c: Clip) => c.start <= frame && frame < clipEnd(c),
        );
        return on ? (on.sourceIn + ((frame - on.start) * on.speed) / 30).toFixed(2) : null;
      };
      for (const c of list) {
        const [was, now] = [second(p, p.clips[c.id].start), second(after, c.start)];
        // What was cut off at its head begins at the cut; every other begins on the picture it began on.
        if (was !== null && now !== null && c.duration >= p.clips[c.id].duration)
          expect(Math.abs(Number(was) - Number(now)), `round ${round}`).toBeLessThan(0.06);
      }
    }
  });
});
