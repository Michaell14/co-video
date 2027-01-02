/** What an export says it listens for, before its first picture. */
import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  DEFAULT_DUCK,
  emptyProject,
  makeClip,
  makeTrack,
  type Project,
} from '@tandem/core';
import { listeningFor } from '../src/features/export/listening';

const film = (clearVoice: number, duck: boolean): Project =>
  applyEdits(emptyProject(), [
    { op: 'addTrack', track: { ...makeTrack('audio', 0), id: 'a1', speech: true } },
    {
      op: 'addTrack',
      track: { ...makeTrack('audio', 1), id: 'a2', duck: { ...DEFAULT_DUCK, enabled: duck } },
    },
    {
      op: 'addAsset',
      asset: { ...ASSET_DEFAULTS, id: 'f', name: 'f.wav', kind: 'audio', duration: 9, hasAudio: true },
    },
    { op: 'addClip', clip: makeClip('audio', 'a1', { id: 'voice', assetId: 'f', duration: 90, clearVoice }) },
    { op: 'addClip', clip: makeClip('audio', 'a2', { id: 'song', assetId: 'f', duration: 90 }) },
  ]);

describe('what an export listens for', () => {
  it('is said as it is: speech, noise, or both', () => {
    const [speech, noise, both] = [film(0, true), film(60, false), film(60, true)].map(listeningFor);
    expect(speech.stage).toBe('Listening for speech');
    expect(speech.why).toMatch(/^The music in this video goes down while somebody speaks\./);
    // No music goes down in a film where there is only a voice with the noise taken out.
    expect(noise.stage).toBe('Listening to the noise');
    expect(noise.why).not.toContain('music');
    expect(both.why).toContain('music');
    expect(both.why).toContain('Clear voice');
  });
});
