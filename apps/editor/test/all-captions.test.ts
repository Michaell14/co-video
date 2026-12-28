/** The switch "All captions": which captions it is for, and what a drag in the picture takes along. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TEXT, type Clip, type ID } from '@tandem/core';
import { setCurrentSession } from '../src/session/hooks';
import type { Session } from '../src/session/session';
import { captionsBeside, pictureDrag, useAllCaptions } from '../src/state/allCaptions';
import { toast } from '../src/ui/core';
import { clip, stage, track } from './watch-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const text = (content: string, more: Partial<Clip> = {}): Partial<Clip> => ({
  type: 'text',
  text: { ...DEFAULT_TEXT, content },
  ...more,
});

const film = () =>
  stage(
    [
      track('v1', 0),
      track('words', 1, { name: 'Captions' }),
      track('more', 2, { name: 'Captions 2' }),
      track('v4', 3),
    ],
    [
      clip('title', 'v1', 0, 40, text('The film')),
      clip('one', 'words', 0, 40, text('Good morning', { y: 0.4 })),
      clip('two', 'words', 40, 80, text('to you', { y: 0.4 })),
      clip('high', 'words', 80, 120, text('up here', { y: -0.4, scaleX: 2, scaleY: 2 })),
      clip('alone', 'more', 0, 40, text('Both at once')),
    ],
  );

/** An open project, and what a clip has of its place. */
function open() {
  const host = film();
  const session = { store: host.store, canEdit: true, getMeta: host.getMeta } as unknown as Session;
  setCurrentSession(session);
  const place = (id: ID): number[] => {
    const { x, y, scaleX, scaleY, rotation } = host.p.clips[id];
    return [x, y, scaleX, scaleY, rotation].map((v) => Math.round(v * 1000) / 1000);
  };
  return { host, session, place };
}

beforeEach(() => {
  vi.mocked(toast).mockClear();
  useAllCaptions.setState({ on: true, told: false });
});
afterEach(() => setCurrentSession(null));

describe('the captions beside one', () => {
  it('are all of its track, itself first, and none where there is nothing to switch', () => {
    const { p } = film();
    expect(captionsBeside(p, 'two')).toEqual(['two', 'one', 'high']);
    expect(captionsBeside(p, 'alone')).toEqual([]);
    expect(captionsBeside(p, 'title')).toEqual([]);
    expect(captionsBeside(p, 'gone')).toEqual([]);
  });
});

describe('a drag of a caption in the picture', () => {
  it('takes the others along by as much as itself, in one step', () => {
    const { host, session, place } = open();
    session.store.beginGesture();
    const drag = pictureDrag(session, 'one', ['one']);
    drag.set({ x: 0.05, y: 0.35 });
    drag.set({ x: 0.1, y: 0.3 });
    drag.end();
    expect(place('one')).toEqual([0.1, 0.3, 1, 1, 0]);
    expect(place('two')).toEqual([0.1, 0.3, 1, 1, 0]);
    // One that has been given a place of its own keeps it beside the others.
    expect(place('high')).toEqual([0.1, -0.5, 2, 2, 0]);
    expect(place('alone')).toEqual([0, 0, 1, 1, 0]);
    expect(host.steps).toBe(1);
  });

  it('makes them larger by the same share, and turns them by the same angle', () => {
    const { session, place } = open();
    pictureDrag(session, 'one', ['one']).set({ scaleX: 1.5, scaleY: 1.5 });
    expect(place('high').slice(2)).toEqual([3, 3, 0]);
    pictureDrag(session, 'one', ['one']).set({ rotation: 10 });
    expect(place('high')[4]).toBe(10);
  });

  it('says so the first time, and offers to move only the one', () => {
    const { session, place } = open();
    const drag = pictureDrag(session, 'one', ['one']);
    drag.set({ y: 0.1 });
    drag.end();
    const [said, , action] = vi.mocked(toast).mock.calls[0];
    expect(said).toBe('All 3 captions went along.');
    expect(action?.label).toBe('Only this one');
    action?.run();
    expect(place('one')[1]).toBe(0.1);
    expect(place('two')[1]).toBe(0.4);
    expect(place('high')[1]).toBe(-0.4);
    // The switch is off from then on, and the next drag is of the one alone.
    expect(useAllCaptions.getState().on).toBe(false);
    pictureDrag(session, 'one', ['one']).set({ y: 0 });
    expect(place('two')[1]).toBe(0.4);
  });

  it('is said once, and not of a press that moved nothing', () => {
    const { session } = open();
    pictureDrag(session, 'one', ['one']).end();
    expect(toast).not.toHaveBeenCalled();
    for (const y of [0.1, 0.2]) {
      const drag = pictureDrag(session, 'one', ['one']);
      drag.set({ y });
      drag.end();
    }
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it('is of that one alone where several are selected, and of a title anywhere else', () => {
    const { session, place } = open();
    pictureDrag(session, 'one', ['one', 'two']).set({ y: 0 });
    expect(place('one')[1]).toBe(0);
    expect(place('two')[1]).toBe(0.4);
    pictureDrag(session, 'title', ['title']).set({ y: 0.2 });
    expect(place('title')[1]).toBe(0.2);
  });
});
