import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  keptPlayhead,
  makeClip,
  parseProjectFile,
  PAST_THE_END,
  pictureFrame,
  playheadLimit,
  resolveFrame,
  sequenceEnd,
  serializeProject,
} from '../src';
import { addClip, fixture } from './helpers';

/** One clip over frames 30–90 of a 30 fps project. */
const one = () => {
  const f = fixture();
  return { ...f, ...addClip(f.p, f.v1.id, 30, 60) };
};

describe('the picture for a playhead', () => {
  it('is the last frame on the very end, and what is there anywhere else', () => {
    const { p } = one();
    expect([0, 30, 89, 90, 91, 500].map((f) => pictureFrame(p, f))).toEqual([0, 30, 89, 89, 91, 500]);
    expect(resolveFrame(p, 90).layers).toHaveLength(0);
    expect(resolveFrame(p, pictureFrame(p, 90))).toEqual(resolveFrame(p, 89));
    expect(resolveFrame(p, pictureFrame(p, 91)).layers).toHaveLength(0);
  });

  it('is that of the start where there is nothing', () => {
    expect(pictureFrame(fixture().p, 0)).toBe(0);
  });
});

describe('a playhead at rest', () => {
  it('can stand some minutes past the end, and nowhere but at the start of an empty timeline', () => {
    const { p } = one();
    expect(playheadLimit(p)).toBe(90 + PAST_THE_END * 30);
    const at60 = applyEdits(p, [{ op: 'settings', patch: { fpsNum: 60 } }]);
    expect(playheadLimit(at60)).toBe(sequenceEnd(at60) + PAST_THE_END * 60);
    expect(playheadLimit(fixture().p)).toBe(0);
  });

  it('comes back with the end when it stood within, and stays when it was put past it', () => {
    const { p, v1, clip } = one();
    const longer = addClip(p, v1.id, 90, 60).p;
    // The clip it stood behind is taken away again.
    expect(keptPlayhead(longer, p, 150)).toBe(90);
    expect(keptPlayhead(longer, p, 120)).toBe(90);
    expect(keptPlayhead(longer, p, 60)).toBe(60);
    expect(keptPlayhead(longer, p, 200)).toBe(200);
    // Something was put where it stands, or before it.
    expect(keptPlayhead(p, longer, 120)).toBe(120);
    // Not further than it could be put, and not at all once nothing is left.
    const short = applyEdits(p, [{ op: 'updateClip', id: clip.id, patch: { start: 0, duration: 10 } }]);
    expect(keptPlayhead(p, short, playheadLimit(p))).toBe(playheadLimit(short));
    expect(keptPlayhead(p, applyEdits(p, [{ op: 'removeClip', id: clip.id }]), 300)).toBe(0);
  });

  it('comes back with the last picture under a song that goes on, and not from anywhere else', () => {
    const { p: film, v1, a1 } = one();
    const music = makeClip('audio', a1.id, { duration: 900 });
    const song = applyEdits(film, [{ op: 'addClip', clip: music }]);
    const longer = addClip(song, v1.id, 90, 60).p;
    expect(keptPlayhead(longer, song, 150)).toBe(90);
    expect(keptPlayhead(longer, song, 149)).toBe(149);
    expect(keptPlayhead(longer, song, 151)).toBe(151);
    expect(keptPlayhead(longer, song, 900)).toBe(900);
    expect(keptPlayhead(song, longer, 90)).toBe(90);
  });

  it('keeps within another timeline: its frame says nothing of that one', () => {
    const { p } = one();
    expect(keptPlayhead(p, { ...p, seq: 'inside' }, 300)).toBe(90);
  });
});

describe('the date of a file', () => {
  it('is kept with the project, and left out when it is none', () => {
    const { p, asset } = fixture();
    const read = (recordedAt: unknown) => {
      const dated = { ...p, assets: { asset1: { ...asset, recordedAt } } } as typeof p;
      return parseProjectFile(serializeProject(dated))!.assets.asset1;
    };
    expect(read(1_700_000_000_000)).toEqual({ ...asset, recordedAt: 1_700_000_000_000 });
    for (const none of [undefined, 0, -5, 'yesterday', null]) expect(read(none)).toEqual(asset);
  });
});
