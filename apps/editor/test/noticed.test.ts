/** Which of the first steps a project shows to have been done, and which changes are no cut. */
import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  emptyProject,
  insertClips,
  makeClip,
  makeTrack,
  rippleTrim,
  setSpeed,
  splitClips,
  trimClips,
  type Asset,
  type Clip,
  type Edit,
  type Project,
} from '@tandem/core';
import { cutBetween, shownBy } from '../src/features/guide/noticed';

const video = makeTrack('video', 0);
const second = makeTrack('video', 1);
const file = (id: string, kind: Asset['kind']): Asset => ({ ...ASSET_DEFAULTS, id, name: id, kind });
const piece = (assetId: string, start: number, duration: number, init: Partial<Clip> = {}): Clip =>
  makeClip('video', video.id, { assetId, start, duration, ...init });

const after = (p: Project, ...edits: Edit[]): Project => applyEdits(p, edits);
const base = after(
  emptyProject(),
  { op: 'addTrack', track: video },
  { op: 'addTrack', track: second },
  { op: 'addAsset', asset: { ...file('film', 'video'), duration: 60 } },
  { op: 'addAsset', asset: { ...file('other', 'video'), duration: 60 } },
);
const a = piece('film', 0, 100);
const b = piece('other', 100, 100);
/** Two clips one after the other, with footage left at both ends of each. */
const two = after(
  base,
  { op: 'addClip', clip: { ...a, sourceIn: 5 } },
  { op: 'addClip', clip: { ...b, sourceIn: 5 } },
);

describe('what a project shows', () => {
  it('is a file that can be seen, and then a clip made of one', () => {
    expect(shownBy(emptyProject())).toEqual([]);
    const sound = after(emptyProject(), { op: 'addAsset', asset: file('tune', 'audio') });
    expect(shownBy(sound)).toEqual([]);
    expect(shownBy(after(sound, { op: 'addAsset', asset: file('photo', 'image') }))).toEqual(['add']);
    expect(shownBy(base)).toEqual(['add']);
    expect(shownBy(two)).toEqual(['add', 'place']);
  });

  it('is not a title, which needs no file', () => {
    const title = makeClip('text', video.id, { start: 0, duration: 90 });
    expect(shownBy(after(base, { op: 'addClip', clip: title }))).toEqual(['add']);
  });
});

describe('a cut', () => {
  it('is a split', () => {
    expect(cutBetween(two, after(two, ...splitClips(two, [a.id], 40).edits))).toBe(true);
  });

  it('is a trim at either end, shorter or longer, alone or with the rest closing up', () => {
    const cases = {
      end: trimClips(two, [b.id], 'end', -30),
      start: trimClips(two, [a.id], 'start', 30),
      longer: trimClips(two, [b.id], 'end', 30),
      ripple: rippleTrim(two, [a.id], 'end', -30).edits,
    };
    for (const [name, edits] of Object.entries(cases)) {
      expect(edits.length, name).toBeGreaterThan(0);
      expect(cutBetween(two, after(two, ...edits)), name).toBe(true);
    }
  });

  it('is not another speed, a clip that is moved, added or taken away, or an undo', () => {
    const cases: Record<string, Edit[]> = {
      speed: setSpeed(two, [b.id], 2),
      moved: [{ op: 'updateClip', id: b.id, patch: { start: 150 } }],
      added: [{ op: 'addClip', clip: piece('film', 300, 50) }],
      deleted: [{ op: 'removeClip', id: b.id }],
      named: [{ op: 'updateClip', id: b.id, patch: { name: 'the end' } }],
    };
    for (const [name, edits] of Object.entries(cases))
      expect(cutBetween(two, after(two, ...edits)), name).toBe(false);
    const split = after(two, ...splitClips(two, [a.id], 40).edits);
    expect(cutBetween(split, two)).toBe(false);
    expect(cutBetween(two, two)).toBe(false);
  });

  it('is not a clip that lost its end to one put on top of it', () => {
    // A new one, and one that was somewhere else before.
    const fresh = after(two, ...insertClips(two, [piece('other', 60, 40)]).edits);
    expect(fresh.clips[a.id].duration).toBe(60);
    expect(cutBetween(two, fresh)).toBe(false);
    const apart = after(two, { op: 'updateClip', id: b.id, patch: { start: 150 } });
    const moved = after(
      apart,
      { op: 'updateClip', id: b.id, patch: { start: 60 } },
      { op: 'updateClip', id: a.id, patch: { duration: 60 } },
    );
    expect(cutBetween(apart, moved)).toBe(false);
  });

  it('is a trim beside a clip that lay on the same frames before', () => {
    // Two people who each put a clip there at the same moment leave them like that.
    const shared = after(two, { op: 'updateClip', id: b.id, patch: { start: 80 } });
    const shorter = after(shared, { op: 'updateClip', id: a.id, patch: { duration: 90 } });
    expect(cutBetween(shared, shorter)).toBe(true);
  });

  it('is not another frame rate or another timeline', () => {
    const shorter = after(two, ...trimClips(two, [b.id], 'end', -30));
    expect(cutBetween(two, { ...shorter, settings: { ...two.settings, fpsNum: 24 } })).toBe(false);
    expect(cutBetween(two, { ...shorter, seq: 'another' })).toBe(false);
  });

  it('is not the length of a title', () => {
    const title = makeClip('text', second.id, { start: 0, duration: 90 });
    const p = after(two, { op: 'addClip', clip: title });
    const longer = after(p, { op: 'updateClip', id: title.id, patch: { duration: 120 } });
    expect(cutBetween(p, longer)).toBe(false);
  });
});
