/** What is said of a file that something wants to listen to and cannot. */
import { describe, expect, it } from 'vitest';
import { ASSET_DEFAULTS, ProjectStore, type Asset } from '@tandem/core';
import type { Unheard } from '@tandem/engine';
import type { Arrival } from '../src/session/arriving';
import { unheardSaid, type FileHost } from '../src/state/unheard';

const OF = { lacks: 'its pauses are not known', comes: 'Its pauses are looked for as soon as it is here.' };

function said(
  why: Unheard,
  { file, from, here }: { file?: Partial<Asset>; from?: Arrival; here?: 'whole' | 'torn' } = {},
): string {
  const store = new ProjectStore();
  store.commit([
    { op: 'addAsset', asset: { ...ASSET_DEFAULTS, id: 'a', name: 'talk.wav', kind: 'audio', ...file } },
  ]);
  const s: FileHost = {
    store,
    getMeta: () => ({ role: 'editor', user: { name: 'Bo' } }),
    arriving: { get: () => new Map(from ? [['a', from]] : []) },
    media: { get: () => ({ local: !!here, unreadable: here === 'torn' }) },
  };
  return unheardSaid(s, 'a', why, OF);
}

describe('a file that could not be listened to', () => {
  it('is on its way from somebody, is on the device of somebody, or is on a server out of reach', () => {
    const COMES = 'Its pauses are looked for as soon as it is here.';
    expect(said('away', { from: { who: 'Mia', percent: 43 }, file: { createdBy: 'Mia' } })).toBe(
      `Mia is uploading “talk.wav”, 43%. ${COMES}`,
    );
    expect(said('away', { file: { createdBy: 'Mia' } })).toBe(
      `“talk.wav” is still on Mia’s device. ${COMES}`,
    );
    expect(said('away', { file: { createdBy: 'Mia', uploaded: true } })).toBe(
      `“talk.wav” cannot be reached right now. ${COMES}`,
    );
    // What was this person's own is not on somebody else's device.
    expect(said('away', { file: { createdBy: 'Bo' } })).toBe(`“talk.wav” is not here. ${COMES}`);
  });

  it('is broken where it lies here and gave nothing, and nothing is promised of it', () => {
    const TORN = '“talk.wav” cannot be read, so its pauses are not known.';
    expect(said('unreadable')).toBe(TORN);
    expect(said('away', { here: 'whole' })).toBe(TORN);
    expect(said('away', { here: 'torn' })).toBe(TORN);
    expect(said('undecodable', { here: 'whole' })).toMatch(
      /the sound of “talk\.wav”.*, so its pauses are not known\.$/,
    );
  });
});
