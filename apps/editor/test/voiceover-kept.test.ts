/** A voiceover is never thrown away: whatever ends it, what was said goes into its project. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASSET_DEFAULTS, sequenceEnd, type Asset, type ProjectStore } from '@tandem/core';
import { VoiceRecorder } from '@tandem/engine';
import { setCurrentSession } from '../src/session/hooks';
import { atStake } from '../src/session/leaving';
import type { Session } from '../src/session/session';
import { cmd } from '../src/state/commands';
import { useUI } from '../src/state/ui';
import { toast } from '../src/ui/core';
import { deck, staged } from './compound-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));
vi.mock('@tandem/engine', async (original) => ({
  ...(await original<typeof import('@tandem/engine')>()),
  VoiceRecorder: { start: vi.fn() },
}));

const said = (): string[] => vi.mocked(toast).mock.calls.map(([text]) => String(text));
const wav = new Blob(['take'], { type: 'audio/wav' });

interface FakeRecorder {
  latency: number;
  onError: ((err: Error, blob: Blob | null) => void) | null;
  stop: () => Promise<Blob>;
  cancel: () => Promise<void>;
}

function open(frame = 230) {
  const { store } = staged();
  const access = { can: true };
  const sound = { wakeSound: vi.fn(async () => {}), restSound: vi.fn() };
  const player = { ...deck(frame), ...sound, play: vi.fn(), pause: () => {} };
  const meta = { role: 'owner', newer: false, shared: false, player };
  const session = {
    store,
    player,
    getMeta: () => (access.can ? meta : { ...meta, role: 'viewer' }),
    get canEdit() {
      return access.can;
    },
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
  return { session, store, access, player };
}

const takes = (store: ProjectStore): number[] =>
  Object.values(store.get().clips)
    .filter((c) => c.assetId === 'take')
    .map((c) => c.start);

let recorder: FakeRecorder;
beforeEach(() => {
  recorder = {
    latency: 0,
    onError: null,
    stop: vi.fn(async () => wav),
    cancel: vi.fn(async () => {}),
  };
  vi.mocked(VoiceRecorder.start).mockImplementation(async () => recorder as unknown as VoiceRecorder);
});
afterEach(() => {
  vi.mocked(toast).mockClear();
  vi.unstubAllGlobals();
  setCurrentSession(null);
  useUI.getState().set({ seqPath: [], selection: [], recording: null });
});

const end = sequenceEnd(staged().store.get());

describe('a voiceover that is begun where the timeline ends', () => {
  it('is spoken with nothing playing, which would begin at the start again, and goes where it began', async () => {
    // The playhead at rest can stand at the end, and past it.
    for (const at of [end, end + 40]) {
      const { store, player } = open(at);
      await cmd.toggleVoiceover();
      expect(useUI.getState().recording).toMatchObject({ startFrame: at });
      expect(player.play).not.toHaveBeenCalled();
      await cmd.toggleVoiceover();
      expect(takes(store)).toEqual([at]);
    }
  });

  it('is spoken over the last frames as they play', async () => {
    const { store, player } = open(end - 1);
    await cmd.toggleVoiceover();
    expect(player.play).toHaveBeenCalledOnce();
    await cmd.toggleVoiceover();
    expect(takes(store)).toEqual([end - 1]);
  });
});

describe('the audio device and a voiceover', () => {
  it('is awake before the recording begins: the picture would lie behind it by as long as it takes', async () => {
    const { player } = open();
    let awake = (): void => {};
    player.wakeSound.mockImplementation(() => new Promise((resolve) => (awake = resolve)));
    vi.mocked(VoiceRecorder.start).mockClear();
    const begun = cmd.toggleVoiceover();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(VoiceRecorder.start).not.toHaveBeenCalled();
    awake();
    await begun;
    expect(VoiceRecorder.start).toHaveBeenCalledOnce();
    expect(player.play).toHaveBeenCalledOnce();
    // What plays lets it go again by itself.
    expect(player.restSound).not.toHaveBeenCalled();
    await cmd.toggleVoiceover();
  });

  it('is not waited for once the recording runs: it may sleep again when the microphone is allowed', async () => {
    const { player } = open();
    await cmd.toggleVoiceover();
    expect(player.play.mock.calls).toEqual([[1, { atOnce: true }]]);
    await cmd.toggleVoiceover();
  });

  it('is let go of again when nothing plays: the microphone is refused, or the timeline is over', async () => {
    const { player } = open(end);
    vi.mocked(VoiceRecorder.start).mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
    await cmd.toggleVoiceover();
    expect(player.restSound).toHaveBeenCalledOnce();
    await cmd.toggleVoiceover();
    expect(player.play).not.toHaveBeenCalled();
    expect(player.restSound).toHaveBeenCalledTimes(2);
    await cmd.toggleVoiceover();
  });
});

describe('a voiceover that is begun over an open file', () => {
  it('closes the file: what is spoken over is what is seen', async () => {
    const { player } = open(10);
    useUI.getState().set({ sourceAsset: 'file' });
    await cmd.toggleVoiceover();
    expect(useUI.getState().sourceAsset).toBeNull();
    expect(player.play).toHaveBeenCalledOnce();
    await cmd.toggleVoiceover();
  });
});

describe('a voiceover that nobody stopped', () => {
  it('is on the timeline as far as it went when the microphone goes away', async () => {
    const { store } = open();
    await cmd.toggleVoiceover();
    recorder.onError!(new Error('The microphone was disconnected.'), wav);
    // The next one can only begin once this one has a place.
    await cmd.keepVoiceover();
    expect(takes(store)).toEqual([230]);
    expect(useUI.getState().recording).toBeNull();
    expect(said()).toEqual([
      'The microphone was disconnected. What was recorded until then is on the timeline.',
    ]);
    // It is over: the shortcut starts another one.
    await cmd.toggleVoiceover();
    expect(VoiceRecorder.start).toHaveBeenCalledTimes(2);
    await cmd.keepVoiceover();
  });

  it('is there once when it is stopped in the moment the microphone goes away', async () => {
    const { store } = open();
    await cmd.toggleVoiceover();
    const stopped = cmd.toggleVoiceover();
    recorder.onError!(new Error('The microphone was disconnected.'), wav);
    await stopped;
    expect(takes(store)).toEqual([230]);
    expect(said()).toEqual(['Voiceover added to the timeline.']);
  });

  it('says so when there was nothing in it yet', async () => {
    const { store } = open();
    await cmd.toggleVoiceover();
    recorder.onError!(new Error('The microphone was disconnected.'), null);
    await cmd.keepVoiceover();
    expect(takes(store)).toEqual([]);
    expect(said()).toEqual(['The microphone was disconnected. Nothing was recorded until then.']);
  });

  it('is on the timeline of the project that was left, and named with it', async () => {
    const { store } = open();
    await cmd.toggleVoiceover();
    const kept = cmd.keepVoiceover();
    setCurrentSession(null);
    await kept;
    expect(recorder.cancel).not.toHaveBeenCalled();
    expect(takes(store)).toEqual([230]);
    expect(said()).toEqual([
      `The recording was stopped. It is on the timeline of “${store.root().settings.name}”.`,
    ]);
    // Nothing of a project that is not on the screen is selected.
    expect(useUI.getState().selection).toEqual([]);
    expect(cmd.keepVoiceover()).toBeNull();
  });

  it('is downloaded when its person may not change the project any more', async () => {
    const { store, access } = open();
    const link = { href: '', download: '', click: vi.fn(), remove: () => {} };
    vi.stubGlobal('document', {
      createElement: () => link,
      body: { append: () => {}, appendChild: () => {} },
    });
    await cmd.toggleVoiceover();
    access.can = false;
    await cmd.toggleVoiceover();
    expect(takes(store)).toEqual([]);
    expect(link.click).toHaveBeenCalledOnce();
    expect(link.download).toBe('Voiceover 1.wav');
    expect(said()[0]).toMatch(/Your recording was downloaded instead\.$/);
  });

  it('does not begin in a project that was left while the browser asked for the microphone', async () => {
    open();
    let allow = (): void => {};
    vi.mocked(VoiceRecorder.start).mockImplementation(
      () => new Promise((resolve) => (allow = () => resolve(recorder as unknown as VoiceRecorder))),
    );
    const begun = cmd.toggleVoiceover();
    setCurrentSession(null);
    await vi.waitFor(() => expect(VoiceRecorder.start).toHaveBeenCalled());
    allow();
    await begun;
    expect(recorder.cancel).toHaveBeenCalledOnce();
    expect(useUI.getState().recording).toBeNull();
    expect(atStake()).toEqual([]);
  });

  it('keeps the page from going until the project has it', async () => {
    open();
    let finish = (): void => {};
    recorder.stop = () => new Promise((resolve) => (finish = () => resolve(wav)));
    expect(atStake()).toEqual([]);
    await cmd.toggleVoiceover();
    expect(atStake()).toEqual(['recording']);
    const done = cmd.toggleVoiceover();
    expect(atStake()).toEqual(['recording']);
    finish();
    await done;
    expect(atStake()).toEqual([]);
  });
});
