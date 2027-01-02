/** The voice beside shots that have a sound of their own: for the captions and for the music that goes down. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  emptyProject,
  makeClip,
  makeTrack,
  type Clip,
  type Edit,
  type ID,
  type Project,
  type Spans,
} from '@tandem/core';
import type { SpeechFinder } from '@tandem/engine';
import { currentSession } from '../src/session/hooks';
import { draftOf, keepDraft } from '../src/state/captionBar';
import { cmd } from '../src/state/commands';
import { useUI } from '../src/state/ui';
import { toast } from '../src/ui/core';
import { storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const said = (): string[] => vi.mocked(toast).mock.calls.map(([text]) => String(text));

const sound = (name: ID, on: ID, patch: Partial<Clip> = {}): Edit[] => [
  {
    op: 'addAsset',
    asset: { ...ASSET_DEFAULTS, id: name, name: `${name}.wav`, kind: 'audio', duration: 60, hasAudio: true },
  },
  { op: 'addClip', clip: makeClip('audio', on, { id: `c-${name}`, assetId: name, duration: 900, ...patch }) },
];

/** A shot with the sound of a street on A1, a voice that was recorded apart on A2, and a song on A3. */
const film = (): Project =>
  applyEdits(emptyProject(), [
    { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v1' } },
    ...[1, 2, 3].map((n): Edit => ({
      op: 'addTrack',
      track: { ...makeTrack('audio', n - 1), id: `a${n}`, name: '' },
    })),
    { op: 'addClip', clip: makeClip('solid', 'v1', { id: 'shot', duration: 900, linkId: 'l' }) },
    ...sound('street', 'a1', { linkId: 'l' }),
    ...sound('memo', 'a2'),
    ...sound('song', 'a3'),
  ]);

const HEARD: Record<ID, Spans> = {
  street: [],
  memo: [
    [1, 5],
    [7, 12],
    [14, 20],
  ],
  song: [[0, 30]],
};

/** Somebody who knows nothing of a file before it was asked for, and then `heard` of it. */
function listener(heard: Record<ID, Spans>) {
  const known = new Set<ID>();
  const of = (id: ID) => (known.has(id) ? (heard[id] ?? []) : null);
  const finder = {
    version: 1,
    asked: [] as ID[],
    of,
    known: of,
    talk: of,
    said: of,
    unheard: () => false,
    whyUnheard: () => null,
    leave: () => {},
    progress: () => 1,
    subscribe: () => () => {},
    ready: async (ids: readonly ID[]) => {
      await Promise.resolve();
      for (const id of ids) {
        if (!known.has(id)) finder.asked.push(id);
        known.add(id);
      }
    },
  };
  return finder;
}

function stage(heard = HEARD) {
  const store = storeOf(film());
  open(store, 0);
  const speech = listener(heard);
  const closing = new AbortController();
  Object.assign(currentSession()!, { speech: speech as unknown as SpeechFinder, closing });
  return { store, speech, tracks: () => store.get().tracks };
}

beforeEach(() => {
  vi.mocked(toast).mockClear();
  vi.stubGlobal('window', { innerWidth: 1440, innerHeight: 900 });
  useUI.getState().set({ workspace: 'edit', mixerDrawer: null, selection: [], linkedSelection: true });
});
afterEach(() => vi.unstubAllGlobals());

describe('the music that goes down', () => {
  it('goes down for the one who is heard, when nobody is on the track that was taken for the voice', async () => {
    const { store, tracks } = stage();
    const before = store.undoManager.undoStack.length;
    cmd.toggleDucking(['a3']);
    // At once for the sound of the shots, as long as nothing is known.
    expect([tracks().a1.speech, tracks().a2.speech]).toEqual([true, false]);
    await vi.waitFor(() => expect(tracks().a2.speech).toBe(true));
    expect(tracks().a1.speech).toBe(false);
    expect(said().at(-1)).toBe('Nobody is heard on A1. A3 goes down while somebody speaks on A2.');
    // One press, and one step to undo.
    expect(store.undoManager.undoStack.length).toBe(before + 1);
    store.undoManager.undo();
    expect([tracks().a1.speech, tracks().a2.speech, tracks().a3.duck]).toEqual([false, false, null]);
  });

  it('is right at once where the files have been listened to before', async () => {
    const { speech, tracks } = stage();
    await speech.ready(['street', 'memo', 'song']);
    cmd.toggleDucking(['a3']);
    expect([tracks().a1.speech, tracks().a2.speech]).toEqual([false, true]);
    expect(said()).toEqual(['A3 goes down while somebody speaks on A2.']);
  });

  it('stays with the track somebody has said, and says that nobody is heard there', async () => {
    const { store, tracks } = stage();
    store.commit([{ op: 'updateTrack', id: 'a1', patch: { speech: true } }]);
    cmd.toggleDucking(['a3']);
    await vi.waitFor(() => expect(said().length).toBe(2));
    expect(said()[1]).toBe('No speech was found on A1, so A3 stays as loud as it is.');
    expect([tracks().a1.speech, tracks().a2.speech]).toEqual([true, false]);
  });

  it('is not written again once the press has been undone', async () => {
    const { store, speech, tracks } = stage();
    cmd.toggleDucking(['a3']);
    store.undoManager.undo();
    await vi.waitFor(() => expect(speech.asked).toContain('street'));
    await new Promise((go) => setTimeout(go, 5));
    expect([tracks().a1.speech, tracks().a2.speech, tracks().a3.duck]).toEqual([false, false, null]);
  });
});

const TEXT = 'Here is how I make coffee. First I boil the water. Then I wait for half a minute and pour it.';

describe('captions from a text', () => {
  const captions = (p: Project): Clip[] =>
    Object.values(p.clips)
      .filter((c) => c.type === 'text')
      .sort((a, b) => a.start - b.start);

  it('go by the one who is heard, when nobody is on the track that was ticked by itself', async () => {
    const { store } = stage();
    await cmd.makeCaptions({ text: TEXT, tracks: ['a1'] }, true);
    expect(said().at(-1)).toMatch(/lined up roughly.*Nobody is heard on A1, so they go by A2\.$/);
    expect(Math.abs(captions(store.get())[0].start - 30)).toBeLessThan(15);
  });

  it('go by the track that somebody has ticked, whoever is heard on another', async () => {
    const { store, speech } = stage();
    await cmd.makeCaptions({ text: TEXT, tracks: ['a1'] });
    expect(said().at(-1)).toMatch(/Nobody was heard speaking/);
    expect(speech.asked).toEqual(['street']);
    expect(captions(store.get())[0].start).toBe(0);
  });

  it('give the text back when they are undone, and only then', async () => {
    const { store } = stage();
    const s = currentSession()!;
    const text = () => draftOf(s).text;
    keepDraft(s, { text: TEXT, voices: ['a2'], between: false });
    await cmd.makeCaptions({ text: TEXT, tracks: ['a2'] });
    expect(text()).toBe('');
    store.undo();
    expect(draftOf(s)).toEqual({ text: TEXT, voices: ['a2'], between: false });
    // Made anew of the same text without a letter being typed, it is still there for the next time.
    await cmd.makeCaptions({ text: TEXT, tracks: ['a2'] });
    expect(text()).toBe('');
    store.undo();
    expect(text()).toBe(TEXT);
    store.redo();
    expect(text()).toBe('');
  });
});
