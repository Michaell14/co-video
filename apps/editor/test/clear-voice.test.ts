import { describe, expect, it } from 'vitest';
import {
  ASSET_DEFAULTS,
  makeClip,
  makeTrack,
  ProjectStore,
  type Clip,
  type Edit,
  type ID,
  type Track,
} from '@tandem/core';
import type { NoisePrint, Unheard } from '@tandem/engine';
import type { Session } from '../src/session/session';
import { clearVoiceAt, hearNoise, setClearVoiceIn, type VoiceHost } from '../src/state/clearVoice';
import { useUI } from '../src/state/ui';

/** What a session has is what is asked for. */
const ofSession: (s: Session) => VoiceHost = (s) => s;
void ofSession;

const file = (id: ID) => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.mp4`,
  kind: 'video' as const,
  duration: 60,
  hasVideo: true,
  hasAudio: true,
});
const track = (id: ID, order: number, init: Partial<Track> = {}): Track => ({
  ...makeTrack(id[0] === 'a' ? 'audio' : 'video', order),
  id,
  ...init,
});
const clip = (id: ID, trackId: ID, start: number, init: Partial<Clip> = {}): Clip =>
  makeClip(trackId[0] === 'a' ? 'audio' : 'video', trackId, {
    id,
    assetId: 'talk',
    start,
    duration: 100,
    ...init,
  });

/** A take in three pieces with its picture, somebody else on a locked track, and a compound clip. */
const FILM: Edit[] = [
  ...[track('v1', 0), track('a1', 0), track('a2', 1, { name: 'Guest', locked: true }), track('a3', 2)].map(
    (t): Edit => ({ op: 'addTrack', track: t }),
  ),
  ...['talk', 'guest', 'song'].map((id): Edit => ({ op: 'addAsset', asset: file(id) })),
  { op: 'addSequence', sequence: { id: 'inside', name: 'Inside', createdAt: 0 } },
  ...[
    clip('shot', 'v1', 0, { linkId: 'l' }),
    clip('one', 'a1', 0, { linkId: 'l' }),
    clip('two', 'a1', 100, { sourceIn: 10 }),
    clip('three', 'a1', 200, { sourceIn: 20 }),
    clip('guest1', 'a2', 0, { assetId: 'guest' }),
    clip('taken', 'a2', 100),
    clip('song1', 'a3', 0, { assetId: 'song' }),
    clip('inner', 'a3', 100, { assetId: null, seqId: 'inside' }),
  ].map((c): Edit => ({ op: 'addClip', clip: c })),
];

/** A print of white noise at one place for each level given: bins of the same power, all of the time. */
const print = (...places: [at: number, power: number][]): NoisePrint => ({
  rate: 48000,
  channels: 1,
  places: places.map(([at, power]) => ({
    at,
    levels: [new Float32Array(1025).fill(power)],
    holds: new Float32Array(1025).fill(1),
    tones: [],
  })),
  guessed: false,
});
const LOUD = 1;
const HARDLY = 1e-9;

const DOWN = 'Turns down the steady noise in this clip.';

function seat(role: 'editor' | 'viewer' = 'editor') {
  const prints: Record<ID, NoisePrint | Unheard> = {};
  const told = new Set<() => void>();
  let part = 0;
  const speech: VoiceHost['speech'] = {
    knownPrint: (id) => (typeof prints[id] === 'object' ? prints[id] : null),
    whyNoiseUnheard: (id) => (typeof prints[id] === 'string' ? prints[id] : null),
    noiseLeft: () => false,
    ready: async (_, signal, noisy = []) => {
      for (const id of noisy) {
        await Promise.resolve();
        signal?.throwIfAborted();
        prints[id] ??= print([5, LOUD]);
        part += 1 / noisy.length;
        told.forEach((fn) => fn());
      }
    },
    progress: () => part,
    subscribe: (fn) => {
      told.add(fn);
      return () => told.delete(fn);
    },
  };
  const store = new ProjectStore();
  store.commit(FILM);
  store.undoManager.clear();
  return { store, prints, told, speech, getMeta: () => ({ role }) };
}

const strengths = (s: VoiceHost): Record<ID, number> =>
  Object.fromEntries(
    Object.values(s.store.get().clips)
      .filter((c) => c.clearVoice)
      .map((c) => [c.id, c.clearVoice]),
  );

describe('Clear voice on a clip', () => {
  it('is set on the sound of what is selected, and taken back in one step', () => {
    const s = seat();
    expect(clearVoiceAt(s, ['shot'])).toEqual({
      clips: ['one'],
      strength: 0,
      pieces: [],
      says: null,
      unknown: ['talk'],
      left: false,
      refused: null,
    });
    expect(setClearVoiceIn(s, ['shot'], 50.4)).toEqual({ done: true, said: 'Clear voice is at 50.' });
    expect(strengths(s)).toEqual({ one: 50 });
    const at = clearVoiceAt(s, ['shot']);
    expect(at.strength).toBe(50);
    // The other pieces of the take have the noise still, except the one that cannot be changed.
    expect(at.pieces).toEqual(['two', 'three']);
    s.store.undo();
    expect(strengths(s)).toEqual({});
    expect(setClearVoiceIn(s, ['one'], 400).said).toBe('Clear voice is at 100.');
    expect(setClearVoiceIn(s, ['one'], -3).said).toBe('Clear voice is off.');
  });

  it('is set on a sound alone that was taken alone, and not on those it was lined up with', () => {
    const s = seat();
    s.store.commit([{ op: 'updateClip', id: 'song1', patch: { linkId: 'l' } }]);
    const ui = useUI.getState();
    ui.select(['shot', 'one', 'song1']);
    expect(clearVoiceAt(s, ['shot', 'one', 'song1']).clips).toEqual(['one', 'song1']);
    ui.selectAlone(['one']);
    expect(clearVoiceAt(s, ['one']).clips).toEqual(['one']);
    expect(setClearVoiceIn(s, ['one'], 60).said).toBe('Clear voice is at 60.');
    expect(strengths(s)).toEqual({ one: 60 });
    // A picture has no sound of its own, and those linked to it are all there is to set it on.
    ui.selectAlone(['shot']);
    expect(clearVoiceAt(s, ['shot']).clips).toEqual(['one', 'song1']);
    ui.clearSelection();
  });

  it('goes to all the pieces of a take where that is asked for', () => {
    const s = seat();
    setClearVoiceIn(s, ['two'], 30);
    expect(clearVoiceAt(s, ['one', 'two'])).toMatchObject({ strength: null, pieces: ['three'] });
    const steps = s.store.undoManager.undoStack.length;
    expect(setClearVoiceIn(s, ['one'], 60, { pieces: true })).toEqual({
      done: true,
      said: 'Clear voice is at 60 in 3 clips.',
    });
    expect(strengths(s)).toEqual({ one: 60, two: 60, three: 60 });
    expect(clearVoiceAt(s, ['one'])).toMatchObject({ strength: 60, pieces: [] });
    expect(s.store.undoManager.undoStack).toHaveLength(steps + 1);
    // Set to what it is: that is no step.
    expect(setClearVoiceIn(s, ['one'], 60, { pieces: true }).done).toBe(true);
    expect(s.store.undoManager.undoStack).toHaveLength(steps + 1);
  });

  it('says why it cannot be set, and what stays as it was', () => {
    const s = seat();
    const refused = (ids: ID[]): string | null => {
      const { refused } = clearVoiceAt(s, ids);
      expect(setClearVoiceIn(s, ids, 50)).toEqual({ done: false, said: refused });
      return refused;
    };
    expect(refused(['guest1'])).toBe('Unlock Guest to change the sound there.');
    expect(refused(['inner'])).toBe('Open the compound clip to set Clear voice on the clips inside.');
    expect(refused([])).toBe('Select a clip with sound.');
    expect(refused(['gone'])).toBe('Select a clip with sound.');
    expect(strengths(s)).toEqual({});
    expect(setClearVoiceIn(s, ['one', 'guest1', 'inner'], 50).said).toBe(
      'Clear voice is at 50. Guest is locked and has not changed.',
    );
    expect(strengths(s)).toEqual({ one: 50 });
    const viewer = seat('viewer');
    expect(setClearVoiceIn(viewer, ['one'], 50)).toEqual({
      done: false,
      said: 'You have view-only access to this project.',
    });
    expect(strengths(viewer)).toEqual({});
  });
});

describe('what Clear voice says it does', () => {
  it('goes by what each clip plays of its file', () => {
    const s = seat();
    s.prints.talk = print([2, HARDLY], [12, LOUD], [22, LOUD]);
    s.prints.song = { rate: 0, channels: 0, places: [], guessed: false };
    const says = (...ids: ID[]): string | null => clearVoiceAt(s, ids).says;
    expect(says('one')).toBe('There is hardly any noise in this clip.');
    expect(says('two')).toBe(DOWN);
    expect(says('two', 'three')).toBe(DOWN);
    expect(says('one', 'two')).toMatch(/^The noise is not the same in all of these clips\. Select one/);
    expect(says('song1')).toBe('There is no noise to take out of this clip.');
    s.prints.song = 'unreadable';
    expect(says('song1')).toBe('“song.mp4” cannot be read, so its noise is not known.');
    s.prints.song = 'undecodable';
    expect(says('song1')).toMatch(/the sound of “song\.mp4”.*, so its noise is not known\.$/);
    // One that is on its way is not listened to a second time either, until it is here.
    s.prints.song = 'away';
    expect(says('song1')).toBe(
      '“song.mp4” is not here. Its noise is listened to as soon as the file is here.',
    );
    expect(clearVoiceAt(s, ['song1', 'one']).unknown).toEqual([]);
  });

  it('knows it once the noise has been listened to, and says how far that is', async () => {
    const s = seat();
    const parts: number[] = [];
    expect(clearVoiceAt(s, ['shot', 'song1']).says).toBeNull();
    await hearNoise(s, ['shot', 'song1'], { onProgress: (part) => parts.push(part) });
    expect(parts).toEqual([0.5, 1]);
    expect(s.told.size).toBe(0);
    expect(clearVoiceAt(s, ['shot', 'song1']).says).toBe(DOWN);
    // Nothing is listened to that nobody has asked for.
    expect(Object.keys(s.prints)).toEqual(['talk', 'song']);
  });

  it('gives the listening up when it is told to', async () => {
    const s = seat();
    const stop = new AbortController();
    const heard = hearNoise(s, ['one'], { signal: stop.signal, onProgress: () => {} });
    stop.abort(new Error('enough'));
    await expect(heard).rejects.toThrow('enough');
    expect(s.told.size).toBe(0);
    expect(clearVoiceAt(s, ['one']).says).toBeNull();
    await expect(hearNoise(s, ['one'], { signal: stop.signal })).rejects.toThrow('enough');
  });
});
