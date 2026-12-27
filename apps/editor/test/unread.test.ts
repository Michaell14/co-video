import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Comment } from '@tandem/core';
import { forgetSeen, keepSeen, newIn, readSeen, seenAll } from '../src/features/collab/unread';

const comment = (id: string, authorId: string, answers: string[] = [], resolved = false): Comment => ({
  id,
  frame: 0,
  text: id,
  authorId,
  authorName: authorId,
  authorColor: '#fff',
  createdAt: 0,
  resolved,
  x: null,
  y: null,
  replies: answers.map((by, i) => ({
    id: `${id}-${i}`,
    text: 'yes',
    authorId: by,
    authorName: by,
    authorColor: '#fff',
    createdAt: 0,
  })),
});
const news = (comments: Comment[], seen = {}) => [...newIn(comments, seen, 'me')];

describe('the comments somebody has not seen', () => {
  it('are those of others, and not one’s own', () => {
    expect(news([comment('theirs', 'mia'), comment('mine', 'me')])).toEqual(['theirs']);
    expect(news([comment('theirs', 'mia')], { theirs: 0 })).toEqual([]);
  });

  it('are new again when somebody else has answered, also where one has written oneself', () => {
    expect(news([comment('a', 'mia', ['mia'])], { a: 0 })).toEqual(['a']);
    expect(news([comment('a', 'mia', ['mia', 'me'])], { a: 1 })).toEqual([]);
    expect(news([comment('mine', 'me', ['mia'])])).toEqual(['mine']);
    expect(news([comment('mine', 'me', ['mia'])], { mine: 0 })).toEqual(['mine']);
    // An answer that was taken back is nothing new.
    expect(news([comment('a', 'mia')], { a: 2 })).toEqual([]);
  });

  it('are none once they are settled or gone', () => {
    expect(news([comment('a', 'mia', ['mia'], true)])).toEqual([]);
    expect(news([], { gone: 3 })).toEqual([]);
    // An id like a word every object knows is an id like any other.
    expect(news([comment('constructor', 'mia')])).toEqual(['constructor']);
  });

  it('are none after everything counts as seen', () => {
    const all = [comment('a', 'mia', ['me', 'jo', 'mia']), comment('b', 'me', ['mia']), comment('c', 'jo')];
    expect(seenAll(all, 'me')).toEqual({ a: 2, b: 1, c: 0 });
    expect(news(all, seenAll(all, 'me'))).toEqual([]);
  });
});

describe('what is stored of it', () => {
  it('is read as far as it can be trusted', () => {
    for (const stored of [null, '', '{', 'null', '7', '[]', '"p1"']) expect(readSeen(stored)).toEqual({});
    expect(
      readSeen(
        '{"p1": {"a": 2, "b": -1, "c": "1", "d": 0.5, "e": 0}, "p2": [1], "../p3": {"a": 1}, "p4": {}}',
      ),
    ).toEqual({ p1: { a: 2, e: 0 }, p4: {} });
  });

  const KEY = 'tandem.seen.v1';
  const data = new Map<string, string>();
  const read = (): unknown => JSON.parse(data.get(KEY) ?? 'null');
  beforeEach(() => {
    data.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is kept by project, beside what another tab has kept, and goes with the project', () => {
    keepSeen('p1', { a: 1 });
    data.set(KEY, JSON.stringify({ p1: { a: 1 }, p2: { b: 0 } }));
    keepSeen('p1', { a: 2 });
    expect(read()).toEqual({ p2: { b: 0 }, p1: { a: 2 } });
    forgetSeen('p1');
    expect(read()).toEqual({ p2: { b: 0 } });
    forgetSeen('p2');
    expect(read()).toEqual({});
  });

  it('is of two hundred projects at most, and those looked at last stay', () => {
    for (let i = 0; i < 205; i++) keepSeen(`p${i}`, {});
    const kept = Object.keys(read() as object);
    expect([kept.length, kept[0], kept[199]]).toEqual([200, 'p5', 'p204']);
  });
});
