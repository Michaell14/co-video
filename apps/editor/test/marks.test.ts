/**
 * The marked range of the timeline and the commands that go by it: which end counts for what, and
 * how it stays on the shots it was put around when an edit of one's own moves them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  clipAt,
  clipEnd,
  clipsOnTrack,
  emptyProject,
  makeClip,
  makeTrack,
  sequenceEnd,
  type Clip,
  type MarkedRange,
  type Project,
  type ProjectStore,
} from '@tandem/core';
import { cmd } from '../src/state/commands';
import {
  closeGapAt,
  rangeFollower,
  rippleDeleteClips,
  rippleDeleteRange,
  rippleTrimToFrame,
  roomAt,
  type Rippled,
} from '../src/state/edits';
import { commitEdits, withMarkers } from '../src/state/follow';
import { enterSequence, leaveSequence } from '../src/state/sequences';
import { useUI } from '../src/state/ui';
import { setTimelineWidth } from '../src/state/view';
import { currentSession } from '../src/session/hooks';
import { toast } from '../src/ui/core';
import { plain, staged, storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const ui = () => useUI.getState();
const said = (): string[] => vi.mocked(toast).mock.calls.map(([text]) => String(text));
const marks = (from: number | null, to: number | null): MarkedRange => ({ in: from, out: to });
const clips = (store: ProjectStore): string[] =>
  Object.values(store.get().clips)
    .map((c) => `${c.id} ${c.start}-${clipEnd(c)}`)
    .sort();

beforeEach(() => {
  vi.mocked(toast).mockClear();
  setTimelineWidth(1000);
  ui().set({
    selection: [],
    selectedTransition: null,
    selectedGap: null,
    markersFollow: true,
    rippleMode: false,
    linkedSelection: true,
    seqPath: [],
  });
});

describe('marking on the timeline', () => {
  it('marks one end alone, and the frame that is seen at the end of the film', () => {
    const store = storeOf(plain());
    const player = open(store, 120);
    cmd.markIn();
    expect(player.range).toEqual(marks(120, null));
    player.frame = 140;
    cmd.markOut();
    expect(player.range).toEqual(marks(120, 141));
    cmd.clearRange();
    // Behind the last frame the last one is on show, and that is what is marked.
    player.frame = sequenceEnd(store.get());
    cmd.markOut();
    expect(player.range).toEqual(marks(null, 460));
  });

  it('goes to the end of the timeline where an end is not marked', () => {
    const player = open(storeOf(plain()), 230);
    cmd.markIn();
    cmd.goToRange('out');
    expect(player.frame).toBe(459);
    cmd.goToRange('in');
    expect(player.frame).toBe(230);
    cmd.clearRange();
    cmd.markOut();
    cmd.goToRange('in');
    expect(player.frame).toBe(0);
  });

  it('selects nothing when it marks a clip', () => {
    const player = open(storeOf(plain()), 120);
    cmd.markClip();
    expect(player.range).toEqual(marks(100, 160));
    expect(ui().selection).toEqual([]);
  });

  it('says how to mark when there is nothing to play or to go to', () => {
    const player = open(storeOf(plain()), 120);
    Object.assign(player, { playRange: () => player.range !== null });
    cmd.playRange();
    cmd.goToRange('in');
    expect(said()).toEqual(Array(2).fill(expect.stringContaining('Press I and O to mark one')));
    cmd.markIn();
    cmd.playRange();
    expect(said()).toHaveLength(2);
  });
});

describe('deleting with nothing selected', () => {
  it('takes nothing away while only one end is marked, and says what is missing', () => {
    const store = storeOf(plain());
    const player = open(store, 210);
    const before = store.get();
    cmd.markIn();
    cmd.delete();
    cmd.delete(true);
    cmd.clearRange();
    cmd.markOut();
    cmd.delete();
    cmd.delete(true);
    expect(store.get()).toBe(before);
    expect(player.range).toEqual(marks(null, 211));
    expect(said()).toEqual([
      ...Array(2).fill('Mark an out point too (O), then Delete takes that stretch out.'),
      ...Array(2).fill('Mark an in point too (I), then Delete takes that stretch out.'),
    ]);
  });

  it('takes the marks with the stretch when what follows closes up, and undo brings both back', () => {
    const store = storeOf(plain());
    const player = open(store);
    player.range = marks(100, 160);
    const before = clips(store);
    cmd.delete(true);
    expect(player.range).toBeNull();
    expect(clips(store)).toContain('b 140-200');
    cmd.undo();
    expect(clips(store)).toEqual(before);
    expect(player.range).toEqual(marks(100, 160));
    cmd.redo();
    expect(player.range).toBeNull();
  });

  it('gives the marks back also when markers do not follow ripples', () => {
    const store = storeOf(plain());
    const player = open(store);
    ui().set({ markersFollow: false });
    player.range = marks(100, 160);
    cmd.delete(true);
    expect(player.range).toBeNull();
    cmd.undo();
    expect(player.range).toEqual(marks(100, 160));
  });
});

describe('marks under a ripple', () => {
  /** Ripple delete of `a`, which is in front of the range. */
  const shorten = (): void => {
    ui().set({ selection: ['a'] });
    cmd.delete(true);
  };

  it('stay on their shots, and come back with the undo', () => {
    const store = storeOf(plain());
    const player = open(store);
    player.range = marks(200, 320);
    shorten();
    expect(store.get().clips.b.start).toBe(140);
    expect(player.range).toEqual(marks(140, 260));
    cmd.undo();
    expect(player.range).toEqual(marks(200, 320));
    cmd.redo();
    expect(player.range).toEqual(marks(140, 260));
  });

  it('move by one end alone when only that is marked', () => {
    const player = open(storeOf(plain()));
    player.range = marks(200, null);
    shorten();
    expect(player.range).toEqual(marks(140, null));
  });

  it('stay where they are while markers do not follow', () => {
    const player = open(storeOf(plain()));
    ui().set({ markersFollow: false });
    player.range = marks(200, 320);
    shorten();
    expect(player.range).toEqual(marks(200, 320));
  });

  it('are not moved by an edit that changes nothing, and not by an undo of an older step', () => {
    const store = storeOf(plain());
    const player = open(store);
    // Worked out before, and somebody else has done it by the time it is committed.
    const late = withMarkers(store.get(), rippleDeleteClips(store.get(), ['a']));
    shorten();
    player.range = marks(150, 160);
    commitEdits(currentSession()!, late);
    expect(player.range).toEqual(marks(150, 160));
    player.range = marks(140, 260);
    ui().set({ selection: [] });
    cmd.undo();
    expect(player.range).toEqual(marks(140, 260));
  });

  it('go along inside a compound clip, where markers do not, and leave the main timeline’s alone', () => {
    const { store, seq, pic } = staged();
    const player = open(store);
    player.range = marks(200, 320);
    const session = currentSession()!;
    expect(enterSequence(session, seq, pic)).toBe(true);
    const [first, second] = clipsOnTrack(
      store.get(),
      Object.values(store.get().tracks).find((t) => t.kind === 'video' && t.order === 0)!.id,
    );
    player.range = marks(second.start, clipEnd(second));
    ui().set({ selection: [first.id], linkedSelection: false });
    cmd.delete(true);
    const now = store.get().clips[second.id];
    expect(now.start).toBeLessThan(second.start);
    expect(player.range).toEqual(marks(now.start, clipEnd(now)));
    leaveSequence(session, 1);
    expect(player.range).toEqual(marks(200, 320));
  });
});

describe('the rule for the marks', () => {
  /** Shots back to back but for some gaps on V1, titles above some of them, and a stretch to mark. */
  function film(rnd: () => number) {
    const int = (a: number, b: number): number => a + Math.floor(rnd() * (b - a + 1));
    const v1 = makeTrack('video', 0);
    const v2 = makeTrack('video', 1);
    const shots: Clip[] = [];
    let at = int(0, 1) * int(1, 10);
    for (let i = 0; i < 6; i++) {
      const duration = int(5, 40);
      // Every shot shows frames of the file that no other shows, so that a picture can be told.
      shots.push(makeClip('video', v1.id, { assetId: 'a', start: at, duration, sourceIn: 1 + i * 10 }));
      at += duration + (rnd() < 0.25 ? int(1, 12) : 0);
    }
    const titles: Clip[] = [];
    for (let i = 0, t = int(0, 20); rnd() < 0.7 && i < 3; i++) {
      const duration = int(5, 30);
      titles.push(makeClip('text', v2.id, { start: t, duration }));
      t += duration + int(0, 20);
    }
    const p = applyEdits(emptyProject(), [
      { op: 'addAsset', asset: { ...plain().assets.outer, id: 'a' } },
      ...[v1, v2].map((track) => ({ op: 'addTrack', track }) as const),
      ...[...shots, ...titles].map((clip) => ({ op: 'addClip', clip }) as const),
    ]);
    return { p, v1: v1.id, shots, titles, int };
  }
  /** The pictures of V1 within a range, each by its place in the file. */
  const pictures = (p: Project, track: string, range: MarkedRange | null): number[] => {
    const out: number[] = [];
    for (let f = range?.in ?? 0; range && f < range.out!; f++) {
      const on = clipAt(p, track, f);
      if (on) out.push(Math.round(on.sourceIn * 30) + f - on.start);
    }
    return out;
  };

  /** Shots on V1 from one frame to another, and the marks after what `ripple` does to them. */
  const after =
    (...shots: [number, number][]) =>
    (ripple: (p: Project, ids: string[]) => Rippled, from: number | null, to: number | null) => {
      const track = makeTrack('video', 0);
      const clips = shots.map(([start, end]) =>
        makeClip('video', track.id, { assetId: 'a', start, duration: end - start }),
      );
      const p = applyEdits(emptyProject(), [
        { op: 'addAsset', asset: { ...plain().assets.outer, id: 'a' } },
        { op: 'addTrack', track },
        ...clips.map((clip) => ({ op: 'addClip', clip }) as const),
      ]);
      const r = ripple(
        p,
        clips.map((c) => c.id),
      );
      return rangeFollower(p, r.edits, r.spans)(marks(from, to));
    };

  it('keeps an end in empty time beside the shots in the range, and out of those that are not', () => {
    const film = after([0, 100], [110, 200], [210, 300]);
    const close = (at: number) => (p: Project) => closeGapAt(p, at);
    const room = (at: number) => (p: Project) => roomAt(p, at, 50, Object.keys(p.tracks));
    // The gap in front of the range closes: the range begins where the shot does, also from its first frame.
    expect(film(close(105), 105, 150)).toEqual(marks(100, 140));
    expect(film(close(105), 100, 150)).toEqual(marks(100, 140));
    expect(film(close(105), 102, null)).toEqual(marks(100, null));
    // The gap behind it closes: the shot that comes nearer stays out.
    expect(film(close(205), 50, 205)).toEqual(marks(50, 200));
    expect(film(close(205), 50, 210)).toEqual(marks(50, 200));
    // What is put in beyond the shots of the range moves neither of its ends away from them.
    expect(film(room(100), 100, 200)).toEqual(marks(150, 250));
    expect(film(room(205), 50, 210)).toEqual(marks(50, 210));
    expect(after([0, 100], [100, 200])(room(100), 50, 100)).toEqual(marks(50, 100));
    // And no range begins before the timeline does.
    expect(after([10, 100])(close(5), 5, 50)).toEqual(marks(0, 40));
  });

  it('is gone with the last of what was marked, also where only one end is', () => {
    const film = after([0, 100], [110, 200]);
    const first = (p: Project, [id]: string[]) => rippleDeleteClips(p, [id]);
    expect(film(first, 20, 80)).toBeNull();
    expect(film(first, null, 80)).toBeNull();
    expect(film(first, null, 150)).toEqual(marks(null, 50));
    expect(film(first, 20, null)).toEqual(marks(0, null));
  });

  it('keeps the pictures that were marked in the range, and no others', () => {
    let seed = 3;
    const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const wrong: Record<string, number> = {};
    const ran: Record<string, number> = {};
    for (let n = 0; n < 4000; n++) {
      const { p, v1, shots, titles, int } = film(rnd);
      const end = sequenceEnd(p);
      const from = int(0, end - 2);
      const range = { in: from, out: int(from + 1, end) };
      const shot = shots[int(0, 5)];
      const cut = int(shot.start + 1, clipEnd(shot) - 1);
      const kind = (['shot', 'Q', 'W', 'room', 'gap', 'title', 'range'] as const)[int(0, 6)];
      if (kind === 'title' && !titles.length) continue;
      const r: Rippled =
        kind === 'shot'
          ? rippleDeleteClips(p, [shot.id])
          : kind === 'Q'
            ? rippleTrimToFrame(p, [shot.id], 'start', cut)
            : kind === 'W'
              ? rippleTrimToFrame(p, [shot.id], 'end', cut)
              : kind === 'room'
                ? roomAt(p, int(0, end), int(1, 50), [v1])
                : kind === 'gap'
                  ? closeGapAt(p, int(0, end - 1))
                  : kind === 'range'
                    ? rippleDeleteRange(p, cut, int(cut + 1, end))
                    : rippleDeleteClips(p, [titles[int(0, titles.length - 1)].id]);
      if (r.refused || !r.edits.length) continue;
      const before = pictures(p, v1, range);
      // A stretch without a picture of the film stays on what lies above it instead.
      if (!before.length) continue;
      const after = applyEdits(p, r.edits);
      const all = new Set(pictures(after, v1, { in: 0, out: sequenceEnd(after) }));
      const want = before.filter((x) => all.has(x));
      const got = pictures(after, v1, rangeFollower(p, r.edits, r.spans)(range));
      ran[kind] = (ran[kind] ?? 0) + 1;
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong[kind] = (wrong[kind] ?? 0) + 1;
    }
    for (const kind of ['shot', 'Q', 'W', 'room', 'gap', 'title', 'range'])
      expect(ran[kind], kind).toBeGreaterThan(50);
    expect(wrong).toEqual({});
  });
});
