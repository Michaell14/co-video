/** How far somebody has come with their first steps: where the row of a first project begins and ends. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ONBOARDED } from '../../../e2e/run';
import { standInPage, type FakePage } from './strangers';

const KEY = 'tandem.guide.v1';
let page: FakePage;

// What the project list says to the person comes from the components, which need a document.
vi.mock('../src/ui/core', () => ({ toast: () => {} }));

/** A browser that has these projects, opened for the first time, or with what is stored for the guide. */
async function load(projects: Record<string, object>, stored?: string) {
  vi.resetModules();
  page = standInPage('https://editor.example/', true);
  const entry = {
    name: 'x',
    createdAt: 1,
    updatedAt: 1,
    token: null,
    thumb: null,
    width: 1920,
    height: 1080,
  };
  page.storage.setItem(
    'tandem.projects.v1',
    JSON.stringify(
      Object.entries(projects).map(([id, more]) => ({ ...entry, id, fps: 30, duration: 0, ...more })),
    ),
  );
  if (stored !== undefined) page.storage.setItem(KEY, stored);
  const { onboarding, readOnboarding } = await import('../src/features/guide/onboarding');
  const { registry } = await import('../src/session/registry');
  const { moves } = await import('../src/session/moves');
  return { onboarding, readOnboarding, registry, moves };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the row of a first project', () => {
  it('begins with an empty project of one’s own, when there is no other', async () => {
    const { onboarding } = await load({ mine: {} });
    onboarding.opened('mine', true);
    expect(onboarding.get().first).toEqual({ project: 'mine', done: [] });
    expect(JSON.parse(page.storage.getItem(KEY)!).first.project).toBe('mine');
  });

  it('does not begin for somebody who has edited before', async () => {
    for (const [why, projects, empty] of [
      ['another project', { mine: {}, older: {} }, true],
      ['one they have shared', { mine: {}, older: { token: 't', role: 'owner' } }, true],
      ['a project file', { mine: {} }, false],
    ] as const) {
      const { onboarding } = await load(projects);
      onboarding.opened('mine', empty);
      expect(onboarding.get().first, why).toBeNull();
    }
  });

  it('is not for a project that is somebody else’s, and those do not count as edited before', async () => {
    const theirs = { token: 't', role: 'editor' };
    const { onboarding, registry } = await load({ theirs, deleted: { deletedByOwner: true } });
    for (const id of ['theirs', 'deleted', 'unknown']) {
      onboarding.opened(id, true);
      expect(onboarding.get().first, id).toBeNull();
    }
    registry.upsert({ ...registry.get('deleted')!, id: 'mine', deletedByOwner: undefined });
    onboarding.opened('mine', true);
    expect(onboarding.get().first).toEqual({ project: 'mine', done: [] });
  });

  it('goes along to the next project until something was done, and then stays', async () => {
    const { onboarding, registry } = await load({ first: {} });
    onboarding.opened('first', true);
    const { id: _, ...entry } = registry.get('first')!;
    registry.upsert({ ...entry, id: 'second' });
    onboarding.opened('second', true);
    expect(onboarding.get().first).toEqual({ project: 'second', done: [] });

    onboarding.did('second', 'add');
    onboarding.opened('first', true);
    expect(onboarding.get().first).toEqual({ project: 'second', done: ['add'] });

    // It would never be seen again if it stayed with a project that is gone.
    registry.remove('second');
    onboarding.opened('first', true);
    expect(onboarding.get().first).toEqual({ project: 'first', done: [] });
  });

  it('keeps what was done, in the order of the steps, and tells of each only once', async () => {
    const { onboarding } = await load({ mine: {} });
    onboarding.opened('mine', true);
    const heard = vi.fn();
    onboarding.subscribe(heard);
    onboarding.did('mine', 'play');
    onboarding.did('mine', 'add', 'place');
    onboarding.did('mine', 'add');
    onboarding.did('mine');
    onboarding.did('else', 'cut');
    expect(onboarding.get().first).toEqual({ project: 'mine', done: ['add', 'place', 'play'] });
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('stays for as long as the project is open after the export, and does not come back', async () => {
    const { onboarding } = await load({ mine: {} });
    onboarding.opened('mine', true);
    onboarding.did('mine', 'add', 'export');
    expect(onboarding.get().first).toEqual({ project: 'mine', done: ['add', 'export'] });
    onboarding.opened('mine', false);
    expect(onboarding.get().first).toBe('over');
    onboarding.opened('mine', true);
    onboarding.did('mine', 'cut');
    expect(onboarding.get().first).toBe('over');
  });

  it('goes on when the project is published, which gives it another id', async () => {
    const { onboarding, moves } = await load({ mine: {} });
    onboarding.opened('mine', true);
    onboarding.did('mine', 'add');
    moves.leave('mine', 'shared');
    expect(onboarding.get().first).toEqual({ project: 'shared', done: ['add'] });
  });
});

describe('what is kept about the first steps', () => {
  it('is over for good once it was put away, each for itself, also in another tab', async () => {
    const { onboarding } = await load({ mine: {} });
    const heard = vi.fn();
    onboarding.subscribe(heard);
    onboarding.end('visit');
    page.otherTab(KEY, JSON.stringify({ visit: 'over', link: 'over' }));
    expect(heard).toHaveBeenCalledTimes(2);
    onboarding.end('first');
    expect(onboarding.get()).toEqual({ visit: 'over', first: 'over', link: 'over' });
    expect(JSON.parse(page.storage.getItem(KEY)!)).toEqual({ visit: 'over', first: 'over', link: 'over' });
  });

  it('is a first visit where storage holds nonsense', async () => {
    const { readOnboarding } = await load({});
    const nothing = { visit: null, first: null, link: null };
    for (const junk of [
      null,
      'x',
      'null',
      '7',
      '[]',
      '{"visit":1,"first":[],"link":{}}',
      '{"first":{"done":[]}}',
    ])
      expect(readOnboarding(junk), String(junk)).toEqual(nothing);
    const odd = JSON.stringify({ first: { project: 'p', done: ['cut', 'fly', 'add'] } });
    expect(readOnboarding(odd).first).toEqual({ project: 'p', done: ['add', 'cut'] });
  });

  it('lasts as long as the tab where nothing can be stored', async () => {
    const { onboarding } = await load({ mine: {} });
    vi.spyOn(page.storage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    onboarding.end('link');
    expect(onboarding.get().link).toBe('over');
  });

  it('is over in the browser suites, which are about the editor of every day', async () => {
    const { onboarding } = await load({ mine: {} }, ONBOARDED.value);
    expect(ONBOARDED.name).toBe(KEY);
    onboarding.opened('mine', true);
    expect(onboarding.get()).toEqual({ visit: 'over', first: 'over', link: 'over' });
  });
});
