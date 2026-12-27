/**
 * A voiceover is recorded while the playhead runs, and a person can go into a compound clip or
 * back out of one before they stop it. The take is placed on the timeline it was begun on, at the
 * frame it was begun at, and never on another timeline at that timeline's frame of the same number.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASSET_DEFAULTS, MAIN, viewOf, type Asset, type ProjectStore } from '@tandem/core';
import { VoiceRecorder } from '@tandem/engine';
import { setCurrentSession } from '../src/session/hooks';
import type { Session } from '../src/session/session';
import { VOICEOVER_ELSEWHERE, cmd } from '../src/state/commands';
import { followSequences, type SequenceHost } from '../src/state/sequences';
import { useUI } from '../src/state/ui';
import { toast } from '../src/ui/core';
import { deck, staged, type Deck } from './compound-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));
vi.mock('@tandem/engine', async (original) => ({
  ...(await original<typeof import('@tandem/engine')>()),
  VoiceRecorder: { start: vi.fn() },
}));

const ui = () => useUI.getState();
const said = (): string[] => vi.mocked(toast).mock.calls.map(([text]) => String(text));

/** As much of a session as recording asks for: a store, a playhead that runs, and a place for files. */
function open(store: ProjectStore, frame: number): { session: Session; player: Deck } {
  const sound = { wakeSound: async () => {}, restSound: () => {} };
  const player = { ...deck(frame), ...sound, play: () => {}, pause: () => {} };
  player.getFrame = () => player.frame;
  player.seek = (f) => void (player.frame = f);
  const meta = { role: 'owner', newer: false, shared: false, player };
  const session = {
    store,
    player,
    getMeta: () => meta,
    canEdit: true,
    importFiles: async (files: File[]): Promise<Asset[]> => {
      const asset: Asset = {
        ...ASSET_DEFAULTS,
        id: 'take',
        name: files[0].name,
        kind: 'audio',
        duration: 2,
        hasAudio: true,
        createdAt: 1,
      };
      store.commit([{ op: 'addAsset', asset }], { undoable: false });
      return [asset];
    },
  } as unknown as Session;
  setCurrentSession(session);
  return { session, player };
}

/** Every clip of the take, with the timeline it is on. */
const takes = (store: ProjectStore): { seq: string; start: number }[] =>
  Object.keys(store.root().sequences).flatMap((seq) =>
    Object.values(viewOf(store.root(), seq).clips)
      .filter((c) => c.assetId === 'take')
      .map((c) => ({ seq, start: c.start })),
  );

beforeEach(() => {
  ui().set({ seqPath: [], selection: [], recording: null });
  vi.mocked(VoiceRecorder.start).mockImplementation(
    async () =>
      ({
        latency: 0,
        onError: null,
        stop: async () => new Blob(['take'], { type: 'audio/wav' }),
        cancel: async () => {},
      }) as unknown as VoiceRecorder,
  );
});

afterEach(() => {
  vi.mocked(toast).mockClear();
  setCurrentSession(null);
  ui().set({ seqPath: [], selection: [], recording: null });
});

describe('a voiceover and the open timeline', () => {
  it('is placed inside the compound clip it was recorded in, where the take began', async () => {
    const { store, seq, pic } = staged();
    const { player } = open(store, 230);
    cmd.openCompound(pic);
    expect(store.looking()).toBe(seq);
    const began = player.frame;
    await cmd.toggleVoiceover();
    player.frame += 45;
    await cmd.toggleVoiceover();
    expect(takes(store)).toEqual([{ seq, start: began }]);
    expect(said()).toContain('Voiceover added to the timeline.');
  });

  it('is kept in the library when the person has left the compound clip before they stop', async () => {
    const { store, seq, pic, snd } = staged();
    const { player } = open(store, 230);
    cmd.openCompound(pic);
    await cmd.toggleVoiceover();
    player.frame += 45;
    cmd.backToParent();
    expect(store.looking()).toBe(MAIN);
    await cmd.toggleVoiceover();
    expect(takes(store)).toEqual([]);
    expect(store.root().assets.take).toBeDefined();
    expect(said()).toContain(VOICEOVER_ELSEWHERE);
    expect(said()).not.toContain('Voiceover added to the timeline.');
    expect(ui().selection).toEqual([pic, snd]);
    expect(seq).not.toBe(MAIN);
  });

  it('is kept in the library when the person went into a compound clip before they stop', async () => {
    const { store, seq, pic } = staged();
    open(store, 230);
    await cmd.toggleVoiceover();
    cmd.openCompound(pic);
    expect(store.looking()).toBe(seq);
    await cmd.toggleVoiceover();
    expect(takes(store)).toEqual([]);
    expect(said()).toContain(VOICEOVER_ELSEWHERE);
  });

  it('is kept in the library when the compound clip it was recorded in was removed meanwhile', async () => {
    const { store, seq, pic, snd } = staged();
    const { session } = open(store, 230);
    cmd.openCompound(pic);
    await cmd.toggleVoiceover();
    // Someone else deletes the compound clip: this person is put back on the main timeline.
    store.look(MAIN);
    store.commit(
      [
        { op: 'removeClip', id: pic },
        { op: 'removeClip', id: snd },
        { op: 'removeSequence', id: seq },
      ],
      { undoable: false },
    );
    followSequences(session as unknown as SequenceHost);
    expect(store.looking()).toBe(MAIN);
    await cmd.toggleVoiceover();
    expect(takes(store)).toEqual([]);
    expect(said()).toContain(VOICEOVER_ELSEWHERE);
  });

  it('is placed on the main timeline after a look inside that ended before the take did', async () => {
    const { store, pic } = staged();
    const { player } = open(store, 230);
    await cmd.toggleVoiceover();
    cmd.openCompound(pic);
    cmd.backToParent();
    expect(player.frame).toBe(230);
    await cmd.toggleVoiceover();
    expect(takes(store)).toEqual([{ seq: MAIN, start: 230 }]);
  });
});
