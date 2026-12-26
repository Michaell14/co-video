/** What is said of an edit goes from the screen once the edit is undone, however that is done. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addAssetToTimeline,
  applyEdits,
  ASSET_DEFAULTS,
  emptyProject,
  makeClip,
  makeTrack,
  type Asset,
  type Clip,
  type Edit,
  type ID,
  type Project,
  type ProjectStore,
} from '@tandem/core';
import { cmd } from '../src/state/commands';
import { useUI } from '../src/state/ui';
import { toast } from '../src/ui/core';
import { listed } from '../src/ui/listed';
import { staged, storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const ui = () => useUI.getState();
const notices = () => vi.mocked(toast).mock.calls;
/** The last notice, and whether it has been called back since. */
function told(): { text: string; gone: () => boolean } {
  const [text, , , , , watch] = notices().at(-1)!;
  const end = vi.fn();
  watch?.(end);
  return { text, gone: () => end.mock.calls.length > 0 };
}

const FILES: Asset[] = [
  { ...ASSET_DEFAULTS, id: 'shot', name: 'shot.mp4', kind: 'video', duration: 9, width: 1920, height: 1080 },
  {
    ...ASSET_DEFAULTS,
    id: 'tall',
    name: 'tall.mp4',
    kind: 'video',
    hasVideo: true,
    duration: 9,
    width: 1080,
    height: 1920,
  },
  { ...ASSET_DEFAULTS, id: 'song', name: 'song.wav', kind: 'audio', duration: 9, hasAudio: true },
];
const project = (clips: Clip[]): Project =>
  applyEdits(emptyProject(), [
    ...(['v1', 'v2'] as ID[]).map((id, i): Edit => ({
      op: 'addTrack',
      track: { ...makeTrack('video', i), id },
    })),
    ...(['a1', 'a2'] as ID[]).map((id, i): Edit => ({
      op: 'addTrack',
      track: { ...makeTrack('audio', i), id },
    })),
    ...FILES.map((asset): Edit => ({ op: 'addAsset', asset })),
    ...clips.map((clip): Edit => ({ op: 'addClip', clip })),
  ]);
const shot = (id: ID, start: number, more: Partial<Clip> = {}): Clip =>
  makeClip('video', 'v1', { id, assetId: 'shot', start, sourceIn: 1, duration: 60, ...more });
const sound = (id: ID, start: number, track = 'a1'): Clip =>
  makeClip('audio', track, { id, assetId: 'song', start, sourceIn: 1, duration: 60 });
const film = (): ProjectStore =>
  storeOf(project([shot('one', 0), shot('two', 60), ...[0, 1, 2].map((i) => sound(`m${i}`, i * 60))]));

beforeEach(() => {
  vi.mocked(toast).mockClear();
  ui().set({ selection: [], selectedTransition: null, seqPath: [], pasteParts: ['grade', 'transform'] });
});

describe('a notice about an edit', () => {
  const edits: [string, (store: ProjectStore) => void][] = [
    ['Glow added', () => cmd.applyEffect('glow')],
    ['2 clips now fill the frame.', () => cmd.fitSelected('cover')],
    ['Winter added to 2 clips', () => cmd.applyLook('winter')],
    ['Crossfade added to 2 cuts', () => (ui().select(['m1', 'm2']), cmd.addCrossfade())],
    [
      'pasted onto 1 clip',
      (store) => {
        store.commit([{ op: 'updateClip', id: 'one', patch: { opacity: 0.4 } }]);
        ui().select(['one']);
        cmd.copyAttributes();
        ui().select(['two']);
        cmd.pasteAttributes();
      },
    ],
  ];

  it.each(edits)('“%s” goes when it is undone', (words, make) => {
    const store = film();
    open(store);
    ui().select(['one', 'two']);
    make(store);
    const { text, gone } = told();
    expect(text).toContain(words);
    // Something else that is done and undone after it leaves it alone.
    store.commit([{ op: 'settings', patch: { background: '#112233' } }]);
    store.undo();
    expect(gone()).toBe(false);
    store.undo();
    expect(gone()).toBe(true);
  });

  it('goes as well when it was about a timeline that is not open', () => {
    const { store, pic } = staged();
    open(store);
    cmd.makeIndependent(pic);
    const { text, gone } = told();
    expect(text).toMatch(/^This clip now shows its own copy/);
    store.undo();
    expect(gone()).toBe(true);
  });

  it('about the first picture and its shape goes with the picture', () => {
    const store = storeOf(project([]));
    open(store);
    cmd.addAsset(store.get().assets.tall);
    const { text, gone } = told();
    expect(text).toContain('upright');
    store.undo();
    expect(gone()).toBe(true);
  });
});

describe('the notice of a clip that came back to another track', () => {
  /** Somebody deletes a sound, another puts something in its place, and the first takes it back. */
  function gaveWay() {
    const store = storeOf(project([sound('m1', 0)]));
    open(store);
    store.commit([{ op: 'removeClip', id: 'm1' }]);
    const other = storeOf(store.root());
    const { edits } = addAssetToTimeline(other.get(), other.get().assets.song, {
      frame: 0,
      audioTrackId: 'a1',
    });
    store.commit(edits, { undoable: false });
    cmd.undo();
    return store;
  }

  it('stays for as long as it is there', () => {
    const store = gaveWay();
    expect(store.get().clips.m1.trackId).toBe('a2');
    const { text, gone } = told();
    expect(text).toContain('A2');
    store.commit([{ op: 'updateClip', id: 'm1', patch: { volume: -3 } }]);
    expect(gone()).toBe(false);
    store.commit([{ op: 'updateClip', id: 'm1', patch: { start: 300, trackId: 'a1' } }]);
    expect(gone()).toBe(true);
  });

  it('goes when the undo is taken back', () => {
    const store = gaveWay();
    const { gone } = told();
    cmd.redo();
    expect(store.get().clips.m1).toBeUndefined();
    expect(gone()).toBe(true);
  });
});

it('names things in a row as a sentence does', () => {
  expect(['', 'a', 'a b', 'a b c'].map((words) => listed(words.split(' ').filter(Boolean)))).toEqual([
    '',
    'a',
    'a and b',
    'a, b and c',
  ]);
});
