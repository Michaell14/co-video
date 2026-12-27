import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  emptyProject,
  linkedIds,
  makeClip,
  makeTrack,
  placeRecording,
  splitClips,
  type Asset,
  type Clip,
  type Project,
  type RecordedAsset,
} from '../src';

const asset = (kind: RecordedAsset['kind'], duration = 10): RecordedAsset => {
  const video = kind === 'screen' || kind === 'camera';
  return {
    kind,
    asset: {
      ...ASSET_DEFAULTS,
      ...{ id: kind, name: kind, kind: video ? 'video' : 'audio', duration },
      ...{ width: video ? 1920 : 0, height: video ? 1080 : 0, hasVideo: video, hasAudio: !video },
    } as Asset,
  };
};

/** Two video tracks and one for sound, the lower one of them full. */
function project(files: RecordedAsset[]): Project {
  const p = emptyProject({ width: 1920, height: 1080, fpsNum: 30, fpsDen: 1 });
  return applyEdits(p, [
    ...Object.keys(p.tracks).map((id) => ({ op: 'removeTrack' as const, id })),
    ...[makeTrack('video', 0), makeTrack('video', 1), makeTrack('audio', 0)].map((t, i) => ({
      op: 'addTrack' as const,
      track: { ...t, id: ['v1', 'v2', 'a1'][i] },
    })),
    ...files.map((f) => ({ op: 'addAsset' as const, asset: f.asset })),
    { op: 'addClip', clip: makeClip('solid', 'v1', { id: 'old', start: 0, duration: 900 }) },
  ]);
}

describe('a recording on the timeline', () => {
  const files = [asset('screen'), asset('computerSound'), asset('camera', 6), asset('microphone')];

  it('lies over itself as it was taken, on tracks that are free, with the camera small above the screen', () => {
    const p = project(files);
    const { edits, created } = placeRecording(p, files, 90);
    const q = applyEdits(p, edits);
    const by: Record<string, Clip> = Object.fromEntries(
      created.map((id) => [q.clips[id].assetId, q.clips[id]]),
    );
    expect(Object.keys(by).sort()).toEqual(['camera', 'computerSound', 'microphone', 'screen']);
    for (const c of Object.values(by)) expect([c.start, c.sourceIn]).toEqual([90, 0]);
    expect([by.screen.duration, by.camera.duration]).toEqual([300, 180]);
    // Nothing that was there is written over.
    expect(q.clips.old).toEqual(p.clips.old);
    expect(by.screen.trackId).toBe('v2');
    expect(q.tracks[by.camera.trackId].order).toBeGreaterThan(q.tracks.v2.order);
    expect(by.microphone.trackId).not.toBe(by.computerSound.trackId);
    expect([by.screen.scaleX, by.screen.x]).toEqual([1, 0]);
    expect(by.camera.scaleX).toBeLessThan(0.45);
    expect(by.camera.x).toBeGreaterThan(0.2);
    expect(by.camera.y).toBeGreaterThan(0.2);
    // A cut goes through all of them.
    expect(new Set(Object.values(by).map((c) => c.linkId)).size).toBe(1);
    const cut = applyEdits(q, splitClips(q, linkedIds(q, by.screen.id), 150).edits);
    expect(Object.values(cut.clips).filter((c) => c.start === 150)).toHaveLength(4);
  });

  it('shows a camera whole when there is no screen, and one sound hangs on nothing', () => {
    const p = project(files);
    const { edits, created } = placeRecording(p, [files[2]], 0);
    const camera = applyEdits(p, edits).clips[created[0]];
    expect([camera.scaleX, camera.x, camera.trackId, camera.linkId]).toEqual([1, 0, 'v2', null]);
  });

  it('puts the camera above the screen also where a lower track is free', () => {
    const p = applyEdits(project(files), [
      { op: 'removeClip', id: 'old' },
      { op: 'addClip', clip: makeClip('solid', 'v2', { id: 'high', start: 0, duration: 900 }) },
    ]);
    // In the order in which a browser may give them.
    const { edits, created } = placeRecording(p, [files[2], files[0]], 0);
    const q = applyEdits(p, edits);
    const [screen, camera] = ['screen', 'camera'].map((k) =>
      created.map((id) => q.clips[id]).find((c) => c.assetId === k)!,
    );
    expect(screen.trackId).toBe('v1');
    expect(q.tracks[camera.trackId].order).toBeGreaterThan(q.tracks.v2.order);
  });
});
