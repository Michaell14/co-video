import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_TEXT, makeClip, makeTrack, ProjectStore, type Edit, type ID } from '@tandem/core';
import type { Session } from '../src/session/session';
import {
  closeCaptionBar,
  endTapping,
  keepStep,
  sitWith,
  toCheck,
  useCaptionBar,
} from '../src/state/captionBar';
import type { TapAlong } from '../src/state/textCaptions';
import { useUI } from '../src/state/ui';

const open: AbortController[] = [];
afterEach(() => open.splice(0).forEach((one) => one.abort()));

/** Four captions on a track, of which the second and the fourth may be off. */
function sitting() {
  const store = new ProjectStore();
  const closing = new AbortController();
  open.push(closing);
  const s = { store, closing } as unknown as Session;
  const ids = ['c1', 'c2', 'c3', 'c4'];
  store.commit([{ op: 'addTrack', track: { ...makeTrack('video', 0), id: 't', name: 'Captions' } }]);
  const step = store.openStep();
  store.commit(
    ids.map((id, i): Edit => ({
      op: 'addClip',
      clip: makeClip('text', 't', {
        id,
        start: 100 * i,
        duration: 60,
        text: { ...DEFAULT_TEXT, content: `Caption ${id}` },
      }),
    })),
    { into: step },
  );
  sitWith(s, 't', ['a1']);
  keepStep(s, { step, put: [], clips: ids, unsure: ['c2', 'c4'] });
  return { s, store, closing };
}
const left = ({ store }: { store: ProjectStore }): ID[] =>
  toCheck(store.get(), useCaptionBar.getState()).map((c) => c.id);

/** One is put 10 frames later, and `unsure` go along that may be off. */
function put(s: Session, id: ID, unsure: ID[] = []): void {
  const step = s.store.openStep();
  const { start } = s.store.get().clips[id];
  s.store.commit([{ op: 'updateClip', id, patch: { start: start + 10 } }], { into: step });
  keepStep(s, { step, put: [id], clips: [id, ...unsure], unsure });
}

describe('the captions that are still to be checked', () => {
  it('are those that may be off, without the ones that somebody has put right or found right', () => {
    const at = sitting();
    expect(left(at)).toEqual(['c2', 'c4']);
    keepStep(at.s, { step: null, put: ['c4'], clips: [], unsure: [] });
    expect(left(at)).toEqual(['c2']);
    put(at.s, 'c2', ['c3']);
    expect(left(at)).toEqual(['c3']);
    expect([...useCaptionBar.getState().certain]).toEqual(['c4', 'c2']);
  });

  it('are what they were when a step is undone, and what they became when it is made again', () => {
    const at = sitting();
    put(at.s, 'c2', ['c3']);
    at.store.undo();
    expect(left(at)).toEqual(['c2', 'c4']);
    expect(useCaptionBar.getState().certain.size).toBe(0);
    at.store.redo();
    expect(left(at)).toEqual(['c3', 'c4']);
  });

  it('do not count any more once somebody has removed them', () => {
    const at = sitting();
    at.store.commit([{ op: 'removeClip', id: 'c2' }]);
    expect(left(at)).toEqual(['c4']);
  });

  it('are gone through again after tapping along, if there are any left', () => {
    const at = sitting();
    useCaptionBar.setState({ mode: 'tap', at: 'c2' });
    endTapping(at.store.get());
    // Back to the one that was looked at, as long as it is still in doubt.
    expect(useCaptionBar.getState()).toMatchObject({ mode: 'check', at: 'c2' });
    put(at.s, 'c2');
    endTapping(at.store.get());
    expect(useCaptionBar.getState()).toMatchObject({ mode: 'check', at: null });
    put(at.s, 'c4');
    endTapping(at.store.get());
    expect(useCaptionBar.getState().mode).toBeNull();
  });

  it('are still known when the line is closed, and not when the project is gone', () => {
    const at = sitting();
    closeCaptionBar();
    expect(left(at)).toEqual(['c2', 'c4']);
    useCaptionBar.setState({ mode: 'check' });
    at.closing.abort();
    expect(useCaptionBar.getState()).toMatchObject({ mode: null, track: null });
  });

  it('are gone with their track, and there again with it, also when making them is undone and made again', () => {
    const at = sitting();
    useCaptionBar.setState({ mode: 'check', at: 'c2' });
    at.store.commit([{ op: 'removeTrack', id: 't' }]);
    expect(useCaptionBar.getState().mode).toBeNull();
    expect(left(at)).toEqual([]);
    at.store.undo();
    expect(useCaptionBar.getState()).toMatchObject({ mode: 'check', at: 'c2' });
    // Back over the making of them and that of the track, and forward again.
    at.store.undo();
    at.store.undo();
    expect(useCaptionBar.getState().mode).toBeNull();
    at.store.redo();
    at.store.redo();
    expect(left(at)).toEqual(['c2', 'c4']);
    expect(useCaptionBar.getState()).toMatchObject({ mode: 'check', at: 'c2' });
    // A line that somebody has closed stays closed.
    closeCaptionBar();
    at.store.undo();
    at.store.undo();
    at.store.redo();
    at.store.redo();
    expect(useCaptionBar.getState().mode).toBeNull();
  });

  it('leave no line behind when somebody takes all captions off the track', () => {
    const at = sitting();
    const tapping = { along: {} as TapAlong, presses: [3], slow: false };
    useCaptionBar.setState({ mode: 'tap', tapping });
    at.store.commit(['c1', 'c2', 'c3'].map((id): Edit => ({ op: 'removeClip', id })));
    expect(useCaptionBar.getState().mode).toBe('tap');
    at.store.commit([{ op: 'removeClip', id: 'c4' }]);
    expect(useCaptionBar.getState()).toMatchObject({ mode: null, tapping: null });
    at.store.undo();
    expect(useCaptionBar.getState()).toMatchObject({ mode: 'check' });
  });

  it('are gone through from the one that is selected, whether it is in doubt or not', () => {
    const at = sitting();
    const looksAt = (): ID | null => useCaptionBar.getState().at;
    const { select, clearSelection } = useUI.getState();
    useCaptionBar.setState({ mode: 'check', at: 'c2' });
    select(['c3']);
    expect(looksAt()).toBe('c3');
    // Several are not one that is meant, none is no other one, and a picture is no caption.
    select(['c1', 'c2']);
    clearSelection();
    select(['picture']);
    expect(looksAt()).toBe('c3');
    at.closing.abort();
    select(['c1']);
    expect(looksAt()).toBeNull();
    clearSelection();
  });
});
