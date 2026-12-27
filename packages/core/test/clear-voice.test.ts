/**
 * What the document holds of Clear voice: one number of a clip. That a project without it is written
 * as it always was, that who has a build from before is kept from a project with it, and that the
 * number goes along wherever a clip goes.
 */
import { describe, expect, it } from 'vitest';
import {
  BASE_SCHEMA,
  DEFAULT_CLEAR_VOICE,
  ProjectStore,
  applyEdits,
  crossfadeAt,
  fileSchema,
  layoutOf,
  layoutOfProject,
  makeClip,
  makeTransition,
  parseProjectFile,
  playsOn,
  serializeProject,
  splitClips,
} from '../src';
import type { Clip, Project } from '../src';
import { fork, keysIn, open, scene, sync } from './store-sequences-helpers';

const asks = (value: unknown): number =>
  layoutOf('clips', 'clearVoice', value, { field: () => undefined, inside: () => false });

/** The scene, with the sound `a1a` at a strength. */
function voiced(clearVoice: number): ProjectStore {
  const { s } = scene();
  s.commit([{ op: 'updateClip', id: 'a1a', patch: { clearVoice } }]);
  return s;
}

describe('Clear voice in the document', () => {
  it('is off for every clip there ever was, and takes nothing of anybody then', () => {
    expect(makeClip('audio', 'a').clearVoice).toBe(0);
    expect(asks(0)).toBe(BASE_SCHEMA);
    expect(asks(null)).toBe(BASE_SCHEMA);
    expect(asks('60')).toBe(BASE_SCHEMA);
    // Builds from before would play the noise, and copy the clip without the number.
    expect(asks(1)).toBe(4);
    expect(asks(DEFAULT_CLEAR_VOICE)).toBe(4);
    const { s } = scene();
    expect(layoutOfProject(s.get())).toBe(BASE_SCHEMA);
    expect(layoutOfProject(voiced(30).get())).toBe(4);
    expect(fileSchema(voiced(30).get())).toBe(4);
    // Once it is off again a file of the project is for everybody.
    const off = voiced(30);
    off.commit([{ op: 'updateClip', id: 'a1a', patch: { clearVoice: 0 } }]);
    expect(fileSchema(off.get())).toBe(BASE_SCHEMA);
  });

  it('is not written while nobody has asked for it, in the document or in a file', () => {
    const { s } = scene();
    s.commit([{ op: 'updateClip', id: 'a1a', patch: { clearVoice: 0, volume: -3 } }]);
    for (const keys of Object.values(keysIn(s, 'clips'))) expect(keys).not.toContain('clearVoice');
    expect(serializeProject(s.get())).not.toContain('clearVoice');
    const file = serializeProject(voiced(35).get());
    expect(file.match(/clearVoice/g)).toHaveLength(1);
    const read = parseProjectFile(file)!;
    expect(read.clips.a1a.clearVoice).toBe(35);
    expect(read.clips.a1b.clearVoice).toBe(0);
  });

  it('is read as a strength, whatever stands there', () => {
    const read = (value: unknown): number => {
      const project = JSON.parse(serializeProject(voiced(50).get()));
      project.project.clips.a1a.clearVoice = value;
      return parseProjectFile(JSON.stringify(project))!.clips.a1a.clearVoice;
    };
    expect([read(250), read(-3), read('loud'), read(null), read(12.5)]).toEqual([100, 0, 0, 0, 12.5]);
  });

  it('stands beside what somebody else changes of the clip at the same moment, and is taken back alone', () => {
    const { s: a } = scene(10);
    const b = fork(a, 20);
    a.commit([{ op: 'updateClip', id: 'a1a', patch: { clearVoice: 70 } }]);
    b.commit([{ op: 'updateClip', id: 'a1a', patch: { volume: -6 } }]);
    sync(a, b);
    for (const s of [a, b]) expect(s.get().clips.a1a).toMatchObject({ clearVoice: 70, volume: -6 });
    a.undo();
    sync(a, b);
    for (const s of [a, b]) expect(s.get().clips.a1a).toMatchObject({ clearVoice: 0, volume: -6 });
    // Whoever comes later finds what there is.
    a.redo();
    sync(a, b);
    const c = open(30);
    sync(a, c);
    expect(c.get().clips.a1a.clearVoice).toBe(70);
  });
});

describe('Clear voice on the pieces of a clip', () => {
  const cut = (p: Project): [Clip, Clip] => {
    const q = applyEdits(p, splitClips(p, ['a1a'], 12).edits);
    const [first, second] = Object.values(q.clips)
      .filter((c) => c.name === 'a1a')
      .sort((x, y) => x.start - y.start);
    return [first, second];
  };

  it('stays with both halves of a cut, which are one take still', () => {
    const p = voiced(55).get();
    const [first, second] = cut(p);
    expect([first.clearVoice, second.clearVoice]).toEqual([55, 55]);
    expect(playsOn(first, { ...second, transIn: makeTransition('dissolve', 8) }, p)).toBe(true);
  });

  it('lets a crossfade be heard where only one side of the cut has it', () => {
    const p = voiced(55).get();
    const [first, second] = cut({
      ...p,
      clips: { ...p.clips, a1a: { ...p.clips.a1a, assetId: 'file', sourceIn: 5 } },
    });
    const into = (clearVoice: number) =>
      crossfadeAt(first, { ...second, transIn: makeTransition('dissolve', 8), clearVoice }, p)!;
    // The one take goes on, and there is nothing to go over into.
    expect(into(55).through).toBe(true);
    expect(into(80).through).toBe(true);
    // Here the noise comes back, and comes in over the length of the crossfade.
    expect(into(0)).toMatchObject({ through: false, before: 4, after: 4 });
  });

  it('means nothing for the sound of a compound clip, whose clips have their own', () => {
    const p = voiced(0).get();
    const nest = (clearVoice: number, start: number, sourceIn: number): Clip =>
      makeClip('audio', p.clips.a1a.trackId, { seqId: 'X', start, duration: 25, sourceIn, clearVoice });
    expect(playsOn(nest(0, 0, 0), nest(50, 25, 1), p)).toBe(playsOn(nest(0, 0, 0), nest(0, 25, 1), p));
  });
});
