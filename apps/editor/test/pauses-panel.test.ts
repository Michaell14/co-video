import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ASSET_DEFAULTS,
  DEFAULT_PAUSES,
  makeClip,
  makeTrack,
  ProjectStore,
  ReviewStore,
  type Edit,
  type ID,
  type Spans,
} from '@tandem/core';
import { listen } from '../src/state/hearCommands';
import { firstAfter } from '../src/features/timeline/pauseMarks';
import type { Session } from '../src/session/session';
import {
  closePauses,
  listenForPauses,
  openPauses,
  pauseAt,
  pausePlan,
  usePauses,
} from '../src/state/pausesPanel';
import { useUI } from '../src/state/ui';
import { toast } from '../src/ui/core';
import { compound } from './compound-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

/** Somebody who talks in the seconds 0 to 2, 4 to 6 and 9 to 12 of a file. */
const TALK: Spans = [
  [0, 2],
  [4, 6],
  [9, 12],
];

const FILM: Edit[] = [
  { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v1' } },
  { op: 'addTrack', track: { ...makeTrack('audio', 0), id: 'a1', speech: true } },
  {
    op: 'addAsset',
    asset: { ...ASSET_DEFAULTS, id: 'talk', name: 'talk.mp4', kind: 'video', duration: 60, hasAudio: true },
  },
  ...(['video', 'audio'] as const).flatMap((type): Edit[] =>
    [0, 1].map((i) => ({
      op: 'addClip',
      clip: makeClip(type, type === 'video' ? 'v1' : 'a1', {
        id: `${type}${i}`,
        assetId: 'talk',
        start: i * 90,
        duration: i ? 270 : 90,
        sourceIn: i * 3,
        linkId: `shot${i}`,
      }),
    })),
  ),
];

interface Seat {
  s: Session;
  /** What was asked to be listened to, and how it ends. */
  asked: ID[][];
  /** What was given up. */
  left: ID[][];
  heard(): void;
}

/** A project in which the file is heard once `heard` is called. */
function seat(known = true): Seat {
  let spans: Spans | null = known ? TALK : null;
  let done = (): void => {};
  const asked: ID[][] = [];
  const left: ID[][] = [];
  const s = {
    store: new ProjectStore(),
    review: new ReviewStore(),
    closing: new AbortController(),
    getMeta: () => ({ role: 'editor' }),
    speech: {
      version: 0,
      talk: vi.fn(() => spans),
      known: () => spans,
      unheard: () => false,
      leave: (ids: ID[]) => void left.push(ids),
      progress: () => 0.5,
      subscribe: () => () => {},
      ready: (ids: ID[], signal?: AbortSignal) => {
        asked.push(ids);
        return new Promise<void>((yes, no) => {
          done = yes;
          signal?.addEventListener('abort', () => no(signal.reason), { once: true });
        });
      },
    },
  };
  s.store.commit(FILM);
  return {
    s: s as unknown as Session,
    asked,
    left,
    heard: () => {
      spans = TALK;
      s.speech.version++;
      done();
    },
  };
}

const TRACK = { tracks: ['a1'] };

afterEach(() => {
  closePauses();
  useUI.setState({ workspace: 'edit' });
});

describe('the pauses while the panel is open', () => {
  it('are worked out once for all who show them, and anew when something is changed', () => {
    const { s } = seat();
    openPauses(s, TRACK);
    const plan = pausePlan(s)!;
    expect(plan.pauses.map(({ from, to }) => [from, to])).toEqual([
      [65, 115],
      [185, 265],
    ]);
    // Which one was heard last is nothing to the plan.
    usePauses.setState({ at: plan.pauses[0].id });
    expect(pausePlan(s)).toBe(plan);
    usePauses.setState({ keep: new Set([plan.pauses[0].id]) });
    expect(pausePlan(s)).not.toBe(plan);
    expect(pausePlan(s)!.pauses.map((pause) => pause.kept)).toEqual([true, false]);
    // Somebody else takes the second shot away.
    s.store.commit([
      { op: 'removeClip', id: 'video1' },
      { op: 'removeClip', id: 'audio1' },
    ]);
    expect(pausePlan(s)!.pauses).toHaveLength(1);
  });

  it('lie on the clips that are cut, each from the start of its clip', () => {
    const { s } = seat();
    openPauses(s, TRACK);
    // The first goes over the cut at frame 90: it is one pause on two clips, and on the picture too.
    for (const type of ['video', 'audio']) {
      expect(pauseAt(s, `${type}0`, 70)).toMatchObject({ from: 65, to: 90 });
      expect(pauseAt(s, `${type}1`, 100)).toMatchObject({ from: 0, to: 25 });
      expect(pauseAt(s, `${type}1`, 200)).toMatchObject({ from: 95, to: 175 });
      expect(pauseAt(s, `${type}1`, 116)).toBeNull();
    }
    expect(pauseAt(s, 'audio0', 70)!.id).toBe(pauseAt(s, 'audio1', 100)!.id);
    // In the other workspaces the lanes show none, so none can be pressed.
    useUI.setState({ workspace: 'colour' as never });
    expect(pauseAt(s, 'audio0', 70)).toBeNull();
  });

  it('are gone with the panel, with the project, and when another timeline is opened', () => {
    const one = seat();
    openPauses(one.s, TRACK);
    expect(closePauses()).toBe(true);
    expect(closePauses()).toBe(false);
    expect(pausePlan(one.s)).toBeNull();
    openPauses(one.s, TRACK);
    one.s.closing.abort();
    expect(usePauses.getState().place).toBeNull();
    // How long a pause has to be is kept, which ones stay is not.
    const two = seat();
    openPauses(two.s, TRACK);
    usePauses.setState({ shortest: 1.5, keep: new Set(['x']) });
    openPauses(two.s, { clips: ['audio0'] });
    expect(usePauses.getState()).toMatchObject({ shortest: 1.5, keep: new Set() });
    usePauses.setState({ shortest: 0.6 });
    const { seq } = compound(two.s.store, ['video1', 'audio1'], 'Scene');
    expect(usePauses.getState().place).not.toBeNull();
    two.s.store.look(seq);
    expect(usePauses.getState().place).toBeNull();
  });
});

describe('listening for the panel', () => {
  it('begins once, and is given up with the panel', async () => {
    const { s, asked, left } = seat(false);
    openPauses(s, TRACK);
    expect(pausePlan(s)).toBeNull();
    // To look whether they are known makes nobody listen.
    expect(s.speech.talk).not.toHaveBeenCalled();
    const first = listenForPauses(s);
    expect(await listenForPauses(s)).toBe(false);
    expect(asked).toEqual([['talk']]);
    expect(usePauses.getState().listening).toBe(true);
    closePauses();
    expect(await first).toBe(false);
    expect(left.flat()).toContain('talk');
    // Closed is not given up: the next time it begins by itself.
    expect(usePauses.getState()).toMatchObject({ listening: false, stopped: false });
  });

  it('is given up as well when another timeline is opened, which knows nothing of these clips', async () => {
    const { s, left } = seat(false);
    const { seq } = compound(s.store, ['video1', 'audio1'], 'Scene');
    openPauses(s, { clips: ['audio0'] });
    const first = listenForPauses(s);
    await Promise.resolve();
    s.store.look(seq);
    expect(await first).toBe(false);
    expect(left).toEqual([['talk']]);
  });

  it('says what came of it where the panel is not on the screen by then', async () => {
    vi.stubGlobal('document', { querySelector: () => null });
    vi.mocked(toast).mockClear();
    const { s, heard } = seat(false);
    // The first shot ends a second after its last word.
    openPauses(s, { clips: ['audio0'] });
    usePauses.setState({ shortest: 1.5 });
    const done = listen(s);
    await Promise.resolve();
    heard();
    await done;
    vi.unstubAllGlobals();
    usePauses.setState({ shortest: DEFAULT_PAUSES.shortest });
    expect(vi.mocked(toast).mock.lastCall![0]).toBe('No pause here is longer than 1.5 seconds.');
  });

  it('ends with the pauses known', async () => {
    const { s, heard, left } = seat(false);
    openPauses(s, TRACK);
    const done = listenForPauses(s);
    await Promise.resolve();
    heard();
    expect(await done).toBe(true);
    expect(pausePlan(s)!.pauses).toHaveLength(2);
    expect(left).toEqual([]);
    // Known, there is nothing to listen to.
    expect(await listenForPauses(s)).toBe(false);
  });
});

it('begins to paint with the first pause that ends behind what is seen', () => {
  const marks = [0, 10, 20, 30].map((from) => ({ id: `${from}`, from, to: from + 5, kept: false }));
  expect(firstAfter(marks, -1)).toBe(0);
  expect(firstAfter(marks, 4.9)).toBe(0);
  expect(firstAfter(marks, 5)).toBe(1);
  expect(firstAfter(marks, 24)).toBe(2);
  expect(firstAfter(marks, 35)).toBe(4);
});
