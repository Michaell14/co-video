import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The module as a page that has just been loaded has it: with nothing but what the tab keeps. */
async function load() {
  vi.resetModules();
  return import('../src/features/collab/drafts');
}

describe('what somebody has begun to write', () => {
  const tab = new Map<string, string>();
  beforeEach(() => {
    tab.clear();
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => tab.get(k) ?? null,
      setItem: (k: string, v: string) => tab.set(k, v),
      removeItem: (k: string) => tab.delete(k),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is there again after a reload, for each project on its own', async () => {
    const before = await load();
    before.draftComment('p', 'Too dark');
    before.draftReply('p', 'c1', { open: true });
    before.draftReply('p', 'c1', { text: 'Try +0.5' });
    const after = await load();
    expect(after.draftsOf('p')).toEqual({
      comment: 'Too dark',
      replies: { c1: { text: 'Try +0.5', open: true } },
    });
    expect(after.draftsOf('q')).toEqual({ comment: '', replies: {} });
  });

  it('keeps words that were given up, and nothing where there are none', async () => {
    const { draftReply, draftComment, draftsOf } = await load();
    draftReply('p', 'c1', { text: 'Half', open: true });
    draftReply('p', 'c1', { open: false });
    expect(draftsOf('p').replies).toEqual({ c1: { text: 'Half', open: false } });
    draftReply('p', 'c1', { text: ' ' });
    draftReply('p', 'c2', { open: true });
    expect(draftsOf('p').replies).toEqual({ c2: { text: '', open: true } });
    draftReply('p', 'c2', { open: false });
    draftComment('p', '');
    expect(tab.size).toBe(0);
  });

  it('goes along when the project goes on under another id', async () => {
    const { draftComment, moveDrafts, draftsOf } = await load();
    draftComment('p', 'Too dark');
    moveDrafts('p', 'q');
    moveDrafts('p', 'q');
    expect(draftsOf('q').comment).toBe('Too dark');
    expect(draftsOf('p').comment).toBe('');
    expect((await load()).draftsOf('q').comment).toBe('Too dark');
  });

  it('is not misled by what somebody else has put there, and does without a tab that keeps things', async () => {
    for (const nonsense of [
      '',
      '7',
      'null',
      '{"comment":7,"replies":{}}',
      '{"comment":"x","replies":null}',
    ]) {
      tab.set('tandem.drafts.p', nonsense);
      expect((await load()).draftsOf('p')).toEqual({ comment: '', replies: {} });
    }
    tab.set('tandem.drafts.p', '{"comment":"x","replies":{"a":null,"b":{"text":7},"c":{"text":"y"}}}');
    expect((await load()).draftsOf('p')).toEqual({
      comment: 'x',
      replies: { c: { text: 'y', open: false } },
    });
    vi.unstubAllGlobals();
    const { draftComment, draftsOf } = await load();
    draftComment('p', 'Still here');
    expect(draftsOf('p').comment).toBe('Still here');
  });
});
