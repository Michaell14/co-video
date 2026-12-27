/** Captions from a subtitle file onto the timeline and back into one. */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  clipEnd,
  emptyProject,
  parseSubtitles,
  toSrt,
  tracksOf,
  FRAME_RATE_PRESETS,
  type Clip,
  type Cue,
  type Fps,
  type Project,
  type ProjectStore,
} from '@tandem/core';
import { captionEdge, titleSeen } from '@tandem/engine';
import { fakeType } from '../../../packages/engine/test/fake-type';
import { captionClips } from '../src/state/edits';
import { cmd } from '../src/state/commands';
import { toast } from '../src/ui/core';
import { storeOf } from './compound-stage';
import { open } from './session-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

beforeAll(fakeType);
beforeEach(() => void vi.mocked(toast).mockClear());

const FPS: Fps = { fpsNum: 25, fpsDen: 1 };
const SHAPES = [
  [1920, 1080],
  [1080, 1920],
  [1080, 1080],
  [1080, 1350],
];

/** The captions of a file with these cues in a new project, and the project itself. */
function imported(cues: Cue[], settings: Partial<Project['settings']> = FPS) {
  const store = storeOf(applyEdits(emptyProject(settings), []));
  open(store);
  cmd.importSubtitles(toSrt(cues));
  return { store, on: captionsOf(store) };
}
/** By track, the lowest first: the words of each caption, and the frames it is shown over. */
const captionsOf = (store: ProjectStore): [string, number, number][][] =>
  tracksOf(store.get()).video.map((t) =>
    clipsOf(store, t.id).map((c) => [c.text!.content, c.start, clipEnd(c)]),
  );
const clipsOf = (store: ProjectStore, track: string): Clip[] =>
  Object.values(store.get().clips)
    .filter((c) => c.trackId === track)
    .sort((a, b) => a.start - b.start);

const cue = (text: string, start: number, end: number): Cue => ({ start, end, text });

describe('captions of a subtitle file', () => {
  it('that are shown at the same time are all there, on tracks of their own above one another', () => {
    const { store, on } = imported([
      cue('Shop', 1, 9),
      cue('What do you mean by that, and why now?', 2, 4),
      cue('I mean\nit', 2, 5),
      cue('Alone', 10, 11),
    ]);
    expect(on.filter((lane) => lane.length)).toEqual([
      [
        ['Shop', 25, 225],
        ['Alone', 250, 275],
      ],
      [['What do you mean by that, and why now?', 50, 100]],
      [['I mean\nit', 50, 125]],
    ]);
    const names = tracksOf(store.get()).video.map((t) => t.name);
    expect(names.slice(-3)).toEqual(['Captions', 'Captions 2', 'Captions 3']);
    const shape = store.get().settings;
    const [a, b, c] = Object.values(store.get().clips)
      .filter((clip) => clip.start <= 50 && clipEnd(clip) > 50)
      .map((clip) => titleSeen(clip, shape, 0))
      .sort((x, y) => y.y0 - x.y0);
    expect(b.y1).toBeLessThan(a.y0);
    expect(c.y1).toBeLessThan(b.y0);
    expect(c.y0).toBeGreaterThan(0);
    // And all of it comes out again as it went in.
    expect(captionClips(store.get(), []).clips).toHaveLength(4);
  });

  it('make room for the next one when they can be read by then', () => {
    // As a machine writes them: each until the next but one.
    const rolling = [
      cue('hello and welcome to it', 0, 4),
      cue('today we talk about', 2, 6),
      cue('one thing', 4, 7),
    ];
    expect(imported(rolling).on.filter((lane) => lane.length)).toEqual([
      [
        ['hello and welcome to it', 0, 50],
        ['today we talk about', 50, 100],
        ['one thing', 100, 175],
      ],
    ]);
    // By a little, as slips of the hand are.
    expect(imported([cue('Yes.', 1, 1.5), cue('No.', 1.4, 2)]).on.filter((lane) => lane.length)).toEqual([
      [
        ['Yes.', 25, 35],
        ['No.', 35, 50],
      ],
    ]);
  });

  it('are taken once when the file has them twice at the same time', () => {
    const twice = [cue('Hello', 1, 2), cue('Hello', 1, 2), cue('Hello', 2, 3)];
    expect(imported(twice).on.flat()).toEqual([
      ['Hello', 25, 50],
      ['Hello', 50, 75],
    ]);
  });

  it('come out again to the frame, at every rate and in every shape, over an hour and more', () => {
    for (const { fpsNum, fpsDen } of FRAME_RATE_PRESETS)
      for (const [width, height] of SHAPES) {
        const settings = { fpsNum, fpsDen, width, height };
        // Each cue ends where the next one begins, at times that lie on no frame.
        const at = (i: number): number => Math.round(i * 36_371.7) / 1000;
        const cues = Array.from({ length: 120 }, (_, i) => cue(`Line ${i}`, at(i), at(i + 1)));
        const { store } = imported(cues, settings);
        const written = () =>
          parseSubtitles(
            toSrt(
              captionClips(store.get(), []).clips.map((c) =>
                cue(c.text!.content, (c.start * fpsDen) / fpsNum, (clipEnd(c) * fpsDen) / fpsNum),
              ),
            ),
          );
        const once = written();
        expect(once).toHaveLength(cues.length);
        const half = (0.5 * fpsDen) / fpsNum + 0.0005 + 1e-9;
        once.forEach((c, i) => {
          expect(Math.abs(c.start - cues[i].start)).toBeLessThanOrEqual(half);
          expect(c.end).toBe(once[i + 1]?.start ?? c.end);
        });
        // What came out goes in again at the very same frames.
        expect(imported(once, settings).on.flat()).toEqual(captionsOf(store).flat());
        for (const clip of captionClips(store.get(), []).clips) expect(clip.y).toBe(captionEdge(settings));
      }
  });

  it('have names that are cut between two characters and not inside one', () => {
    const { store } = imported([cue(`${'a'.repeat(39)}👍👍\nmore`, 0, 1)]);
    expect(Object.values(store.get().clips)[0].name).toBe(`${'a'.repeat(39)}👍`);
  });
});
