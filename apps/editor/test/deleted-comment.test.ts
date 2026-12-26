/** Ctrl+Z right after a comment was deleted brings the comment back, and undoes nothing else. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { bringBackComment, commentDeleted, MEANT_MS } from '../src/state/deletedComment';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const change = (doc: Y.Doc): void => void doc.getMap('clips').set('a', Math.random());

describe('a comment deleted just now', () => {
  it('is what the undo keys mean, once', () => {
    const doc = new Y.Doc();
    const putBack = vi.fn(() => true);
    expect(bringBackComment(doc)).toBe(false);
    commentDeleted(doc, putBack);
    expect(bringBackComment(new Y.Doc())).toBe(false);
    expect(bringBackComment(doc)).toBe(true);
    expect(bringBackComment(doc)).toBe(false);
    expect(putBack).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is not, once something else has been done or its notice has gone', () => {
    const doc = new Y.Doc();
    const other = new Y.Doc();
    change(other);
    commentDeleted(doc, () => true);
    // What somebody else does changes nothing about it, and neither does a look at the project.
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), 'remote');
    doc.transact(() => doc.getMap('clips').size);
    vi.advanceTimersByTime(MEANT_MS - 1);
    expect(bringBackComment(doc)).toBe(true);

    commentDeleted(doc, () => true);
    change(doc);
    expect(bringBackComment(doc)).toBe(false);
    commentDeleted(doc, () => true);
    vi.advanceTimersByTime(MEANT_MS);
    expect(bringBackComment(doc)).toBe(false);
  });

  it('is the last one, and none that its notice has brought back', () => {
    const doc = new Y.Doc();
    const first = vi.fn(() => true);
    commentDeleted(doc, first);
    commentDeleted(doc, () => false);
    expect(bringBackComment(doc)).toBe(false);
    expect(bringBackComment(doc)).toBe(false);
    expect(first).not.toHaveBeenCalled();
  });
});
