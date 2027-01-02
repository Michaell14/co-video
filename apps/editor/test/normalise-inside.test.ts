/**
 * Measuring how loud a clip is takes a while, and a person can go into a compound clip or back out
 * of one before it is done. The clips that were measured get their volume all the same, on the
 * timeline they are on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIN, type ProjectStore } from '@tandem/core';
import { setCurrentSession } from '../src/session/hooks';
import type { Session } from '../src/session/session';
import { cmd } from '../src/state/commands';
import { useUI } from '../src/state/ui';
import { workNow } from '../src/state/working';
import { toast } from '../src/ui/core';
import { deck, staged } from './compound-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));
vi.mock('@tandem/engine', async (original) => ({
  ...(await original<typeof import('@tandem/engine')>()),
  // Four seconds of a tone, whatever file is asked for.
  Sound: class {
    async *buffers() {
      const sampleRate = 48_000;
      const data = Float32Array.from(
        { length: 4 * sampleRate },
        (_, i) => 0.05 * Math.sin((2 * Math.PI * 1000 * i) / sampleRate),
      );
      const buffer = { sampleRate, numberOfChannels: 1, length: data.length, getChannelData: () => data };
      yield { buffer, timestamp: 0 };
    }
  },
  // Half as loud: what is left of the tone when it has gone through Clear voice.
  Cleaned: class {
    constructor(private readonly sound: { buffers(): AsyncIterable<{ buffer: Tone; timestamp: number }> }) {}
    async *buffers() {
      for await (const { buffer, timestamp } of this.sound.buffers()) {
        const data = buffer.getChannelData().map((x) => x / 2);
        yield { buffer: { ...buffer, getChannelData: () => data }, timestamp };
      }
    }
  },
}));

interface Tone {
  getChannelData(): Float32Array;
}

const ui = () => useUI.getState();
const said = (): string[] => vi.mocked(toast).mock.calls.map(([text]) => String(text));

/** As much of a session as the measuring asks for. */
function open(store: ProjectStore): void {
  const meta = { role: 'owner', newer: false, shared: false };
  const media = { audio: {}, audioDecodable: true, audioStart: 0 };
  setCurrentSession({
    store,
    player: deck(230),
    getMeta: () => meta,
    canEdit: true,
    closing: new AbortController(),
    thumbs: { library: { get: async () => media } },
    speech: { ready: async () => {}, leave: () => {}, knownPrint: () => ({ places: [{}] }) },
  } as unknown as Session);
}

const volumeOf = (store: ProjectStore, seq: string): number => store.root().sequences[seq].clips.s.volume;

beforeEach(() => ui().set({ seqPath: [], selection: [] }));

afterEach(() => {
  vi.mocked(toast).mockClear();
  setCurrentSession(null);
  ui().set({ seqPath: [], selection: [] });
});

describe('making a clip as loud as the others, and the open timeline', () => {
  it('sets the volume of the clip that was measured after the person has left its timeline', async () => {
    const { store, seq, pic } = staged();
    open(store);
    cmd.openCompound(pic);
    ui().set({ selection: ['s'] });
    const done = cmd.normalizeLoudness(-14);
    cmd.backToParent();
    expect(store.looking()).toBe(MAIN);
    await done;
    expect(volumeOf(store, seq)).toBeGreaterThan(1);
    expect(said().at(-1)).toBe('Normalised the clip to -14 LUFS.');
    expect(store.undo().changed).toBe(true);
    expect(volumeOf(store, seq)).toBe(0);
  });

  it('measures a file with one channel as it is heard, from both loudspeakers', async () => {
    const { store, seq, pic } = staged();
    open(store);
    cmd.openCompound(pic);
    ui().set({ selection: ['s'] });
    // A tone that goes up to 0.05 has half its power in its mean square. The weighting of the
    // measure takes back at 1 kHz what its own offset adds, so each loudspeaker has -29.0 LUFS.
    const both = 10 * Math.log10(0.05 ** 2 / 2) + 10 * Math.log10(2);
    await cmd.normalizeLoudness(-14);
    expect(Math.abs(volumeOf(store, seq) - (-14 - both))).toBeLessThan(0.15);
  });

  it('measures a clip with Clear voice as it is heard, without the noise', async () => {
    const { store, seq, pic } = staged();
    open(store);
    cmd.openCompound(pic);
    ui().set({ selection: ['s'] });
    await cmd.normalizeLoudness(-14);
    const noisy = volumeOf(store, seq);
    store.commit([{ op: 'updateClip', id: 's', patch: { clearVoice: 50, volume: 0 } }]);
    await cmd.normalizeLoudness(-14);
    expect(volumeOf(store, seq) - noisy).toBeCloseTo(6, 1);
  });

  it('is work like any other: it is named, can be stopped, and changes nothing then', async () => {
    const { store, seq, pic } = staged();
    open(store);
    cmd.openCompound(pic);
    ui().set({ selection: ['s'] });
    const done = cmd.normalizeLoudness(-14);
    expect(workNow()?.name).toBe('Measuring the clip…');
    workNow()!.stop();
    await done;
    expect(workNow()).toBeNull();
    expect(volumeOf(store, seq)).toBe(0);
    expect(said()).toEqual([]);
    // Not twice at once.
    const first = cmd.normalizeLoudness(-14);
    await cmd.normalizeLoudness(-14);
    expect(said()).toEqual(['“Measuring the clip” has to end first.']);
    await first;
    expect(volumeOf(store, seq)).toBeGreaterThan(1);
  });

  it('leaves alone a clip that was deleted meanwhile, and says that nothing was done', async () => {
    const { store, seq, pic } = staged();
    open(store);
    cmd.openCompound(pic);
    ui().set({ selection: ['s'] });
    const done = cmd.normalizeLoudness(-14);
    store.commit([{ op: 'removeClip', id: 's' }]);
    await done;
    expect(store.root().sequences[seq].clips.s).toBeUndefined();
    expect(said().at(-1)).toMatch(/^Nothing to normalise/);
  });
});
