/** The commands about beats: what they do where others work on the same song. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  ASSET_DEFAULTS,
  clipEnd,
  makeClip,
  makeTrack,
  ProjectStore,
  ReviewStore,
  type Beats,
  type Edit,
  type ID,
} from '@tandem/core';
import type { Tapped } from '@tandem/engine';
import { setCurrentSession } from '../src/session/hooks';
import type { Session } from '../src/session/session';
import { cmd } from '../src/state/commands';
import { workNow } from '../src/state/working';
import { toast, type ToastAction } from '../src/ui/core';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));
let found: () => Promise<Tapped>;
vi.mock('@tandem/engine', async (original) => ({
  ...(await original<typeof import('@tandem/engine')>()),
  findBeats: () => found(),
}));

/** One every half second, and a bar from the first on. */
const BEATS: Beats = {
  at: Array.from({ length: 100 }, (_, k) => 500 * k),
  ones: Array.from({ length: 25 }, (_, k) => 4 * k),
};
const FILM: Edit[] = [
  { op: 'settings', patch: { fpsNum: 30, fpsDen: 1 } },
  { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v' } },
  { op: 'addTrack', track: { ...makeTrack('audio', 0), id: 'a' } },
  {
    op: 'addAsset',
    asset: { ...ASSET_DEFAULTS, id: 'song', name: 'Song', kind: 'audio', duration: 60, hasAudio: true },
  },
  {
    op: 'addAsset',
    asset: { ...ASSET_DEFAULTS, id: 'photo', name: 'Photo', kind: 'image', hasVideo: true },
  },
  { op: 'addClip', clip: makeClip('audio', 'a', { id: 'music', assetId: 'song', duration: 1500 }) },
  ...['one', 'two', 'three'].map((id, i): Edit => ({
    op: 'addClip',
    clip: makeClip('image', 'v', { id, assetId: 'photo', start: 100 * i, duration: 100 }),
  })),
];
const SHOTS: ID[] = ['one', 'two', 'three'];

let s: Session;
beforeEach(() => {
  s = {
    store: new ProjectStore(),
    review: new ReviewStore(),
    closing: new AbortController(),
    getMeta: () => ({ role: 'editor' }),
    canEdit: true,
    thumbs: { library: {} },
  } as unknown as Session;
  s.store.commit(FILM);
  setCurrentSession(s);
  vi.mocked(toast).mockReset();
});
afterEach(() => {
  expect(workNow()).toBeNull();
  setCurrentSession(null);
});

const ends = (): number[] => SHOTS.map((id) => clipEnd(s.store.get().clips[id]));
const notice = (): { said: string; action?: ToastAction } => {
  const [said, , action] = vi.mocked(toast).mock.lastCall!;
  return { said: said as string, action };
};

it('finds the beats first and cuts to them, and one Undo takes back both', async () => {
  found = async () => ({ beats: BEATS });
  await cmd.cutToBeat(4, SHOTS);
  expect(ends()).toEqual([60, 120, 180]);
  expect(notice().said).toBe('Marked 100 beats: 120 beats a minute. Cut 3 clips to the beat.');
  notice().action!.run();
  expect(ends()).toEqual([100, 200, 300]);
  expect(s.store.get().assets.song.beats).toBeUndefined();
});

it('cuts to the beats that somebody else has marked while they were still being looked for', async () => {
  found = async () => {
    s.store.commit([{ op: 'updateAsset', id: 'song', patch: { beats: BEATS } }]);
    return { beats: BEATS };
  };
  await cmd.cutToBeat(4, SHOTS);
  expect(ends()).toEqual([60, 120, 180]);
  expect(notice().said).toBe('Cut 3 clips to the beat.');
  // The beats are theirs: only the cuts are taken back.
  notice().action!.run();
  expect(ends()).toEqual([100, 200, 300]);
  expect(s.store.get().assets.song.beats).toEqual(BEATS);
});

it('says why nothing was cut where no beat was found', async () => {
  found = async () => ({ beats: null, why: 'none' });
  await cmd.cutToBeat(4, SHOTS);
  expect(ends()).toEqual([100, 200, 300]);
  expect(notice().said).toBe('No steady beat was found in “Song”.');
});
