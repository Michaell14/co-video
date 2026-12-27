/** The files of a project on this device: what is written first, what is said of it, and what goes away. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Server } from '../src/session/api';
import type { MediaStore as Store } from '../src/session/mediaStore';
import type { TabNews } from '../src/session/tabs';
import { BadDisk, Folder, Loose } from './folders';

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r));
};

let root: Folder;
/** How many tabs have the project open, this one among them. */
let tabs: number;
let MediaStore: typeof Store;
let atStake: () => string[];
let leaving: () => boolean;

beforeEach(async () => {
  vi.resetModules();
  root = new Folder();
  tabs = 1;
  const asks: ((e: { preventDefault(): void }) => void)[] = [];
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: (typeof asks)[0]) => type === 'beforeunload' && asks.push(fn),
  });
  vi.stubGlobal('navigator', {
    storage: { getDirectory: async () => root, estimate: async () => ({}) },
    locks: {
      query: async () => ({
        held: Array.from({ length: tabs }, () => ({ name: 'tandem.open.p1', mode: 'shared' })),
        pending: [{ name: 'tandem.open.p1', mode: 'exclusive' }],
      }),
    },
  });
  ({ MediaStore } = await import('../src/session/mediaStore'));
  ({ atStake } = await import('../src/session/leaving'));
  leaving = () => {
    let asked = false;
    for (const fn of asks) fn({ preventDefault: () => void (asked = true) });
    return asked;
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const folder = async (): Promise<Folder> =>
  (await root.getDirectoryHandle('tandem')).getDirectoryHandle('p1');
const file = (name: string, size = 10): Loose => new Loose(['x'.repeat(size)], name);
const localBlob = async (store: Store, id: string): Promise<string | null> => {
  const blob = (await store.resolver(() => false)(id))?.blob;
  return blob ? new Response(blob.slice().size ? await blob.slice().arrayBuffer() : null).text() : null;
};

describe('files that are being saved', () => {
  it('are written smallest first, and a small one is not kept waiting by a large one', async () => {
    const device = await folder();
    device.slow = true;
    const store = new MediaStore('p1');
    void store.import('film', file('film.mp4', 900));
    await settle();
    void store.import('clip', file('clip.mp4', 500));
    void store.import('epic', file('epic.mp4', 2000));
    void store.import('photo', file('photo.png', 100));
    await settle();
    // The film is under way, and what is smaller goes beside it, one at a time.
    expect([...device.held.keys()]).toEqual(['film', 'clip']);
    expect(store.savingProgress()).toEqual({ files: 4, share: 0 });
    device.held.get('clip')!();
    await settle();
    expect([...device.held.keys()]).toEqual(['film', 'photo']);
    expect(store.savingProgress()).toEqual({ files: 3, share: 500 / 3500 });
    device.held.get('photo')!();
    await settle();
    expect([...device.held.keys()]).toEqual(['film']);
    device.held.get('film')!();
    await settle();
    expect([...device.held.keys()]).toEqual(['epic']);
    device.held.get('epic')!();
    await settle();
    expect(store.savingProgress()).toBeNull();
    expect(store.unkept).toBe(0);
    expect([...device.files.keys()].sort()).toEqual(['clip', 'epic', 'film', 'photo']);
  });

  it('keep the page from going without a question for as long as the project wants them', async () => {
    const device = await folder();
    device.slow = true;
    const store = new MediaStore('p1');
    expect(leaving()).toBe(false);
    void store.import('a', file('a.png'));
    await settle();
    expect(atStake()).toEqual(['import']);
    expect(leaving()).toBe(true);
    // Taken out of the project again.
    store.noteAssets({});
    expect(leaving()).toBe(false);
    store.noteAssets({ a: { uploaded: false } });
    expect(leaving()).toBe(true);
    device.held.get('a')!();
    await settle();
    expect(leaving()).toBe(false);
  });

  it('that found no room are tried again later, and count as not kept until then', async () => {
    const device = await folder();
    device.full = true;
    const store = new MediaStore('p1');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    expect(await store.import('a', file('a.png'))).toBe('no-space');
    await vi.advanceTimersByTimeAsync(10);
    expect(store.get('a')).toMatchObject({ local: true, unsaved: 'failed' });
    expect(store.unkept).toBe(1);
    expect(leaving()).toBe(true);
    // Once a server has it, it is lost to nobody.
    store.noteAssets({ a: { uploaded: true } });
    expect(store.unkept).toBe(0);
    expect(leaving()).toBe(false);
    // Until the project is not on the server any more.
    store.noteAssets({ a: { uploaded: true } }, false);
    expect([store.unkept, leaving()]).toEqual([1, true]);
    device.full = false;
    await vi.advanceTimersByTimeAsync(61_000);
    vi.useRealTimers();
    await settle();
    expect(store.get('a')).toMatchObject({ local: true, unsaved: null });
    expect(device.files.get('a')!.size).toBe(10);
  });
});

describe('a file that goes away', () => {
  it('while it is being saved is told from a device that fails', async () => {
    const device = await folder();
    const store = new MediaStore('p1');
    const lost: string[] = [];
    store.onLost = (id) => lost.push(id);
    const original = file('a.png');
    const saved = store.import('a', original);
    original.gone = true;
    expect(await saved).toBe('unreadable');
    await settle();
    expect(store.get('a')).toMatchObject({ local: false, unsaved: null, unreadable: true });
    expect(lost).toEqual(['a']);
    expect(await localBlob(store, 'a')).toBeNull();
    // Nothing is left that would ask before the page goes, and nothing half-written either.
    expect(leaving()).toBe(false);
    expect([...device.files.keys()]).toEqual([]);
  });

  it('once it was saved is replaced by the copy, for whoever has the original open', async () => {
    await folder();
    const store = new MediaStore('p1');
    const local: string[] = [];
    store.onLocal = (id) => local.push(id);
    const original = file('a.png');
    await store.import('a', original);
    await settle();
    expect(local).toEqual([]);

    const device = await folder();
    device.slow = true;
    const other = file('b.png');
    void store.import('b', other);
    await settle();
    const go = device.held.get('b')!;
    // Changed right after the last of it was read.
    const { set } = device.files;
    device.files.set = (name, value) => {
      other.gone = true;
      return set.call(device.files, name, value);
    };
    go();
    await settle();
    expect(store.get('b')).toMatchObject({ local: true, unsaved: null });
    expect(local).toEqual(['b']);
  });

  it('from where it was, while the last of its copy is written, is there again with the copy', async () => {
    const device = await folder();
    let finish = (): void => {};
    device.finishing = () => new Promise((resolve) => (finish = resolve));
    const store = new MediaStore('p1');
    const local: string[] = [];
    store.onLocal = (id) => local.push(id);
    const original = file('a.png');
    const saved = store.import('a', original);
    await settle();
    // All of it has been read by then, and the viewer asks for it.
    original.gone = true;
    const following = vi.spyOn(store as unknown as { follow(): void }, 'follow');
    for (let i = 0; i < 3; i++) expect(await localBlob(store, 'a')).toBeNull();
    expect(following).not.toHaveBeenCalled();
    expect(store.get('a')).toMatchObject({ local: false, unreadable: true });
    expect(leaving()).toBe(true);
    finish();
    expect(await saved).toBe('saved');
    let progress: unknown = 'not told';
    store.subscribe(() => (progress = store.savingProgress()));
    await settle();
    expect(store.get('a')).toMatchObject({ local: true, unsaved: null, unreadable: false });
    expect(local).toEqual(['a']);
    expect(progress).toBeNull();
    expect(await localBlob(store, 'a')).toBe('xxxxxxxxxx');
  });

  it('from where it was, and the last of its copy fails, is gone', async () => {
    const device = await folder();
    let fail = (): void => {};
    device.finishing = () => new Promise((_, reject) => (fail = () => reject(new Error('Pulled out.'))));
    const store = new MediaStore('p1');
    const original = file('a.png');
    void store.import('a', original);
    await settle();
    original.gone = true;
    expect(await localBlob(store, 'a')).toBeNull();
    let progress: unknown = 'not told';
    store.subscribe(() => (progress = store.savingProgress()));
    fail();
    await settle();
    expect(store.get('a')).toMatchObject({ local: false, unsaved: null, unreadable: true });
    expect([progress, store.unkept, leaving()]).toEqual([null, 0, false]);
  });

  it('or is written to while it is copied is told from one that was only moved', async () => {
    const device = await folder();
    let finish = (): void => {};
    device.finishing = () => new Promise((resolve) => (finish = resolve));
    const store = new MediaStore('p1');
    const results: string[] = [];
    for (const [id, how] of [
      ['a', 'changed'],
      ['b', 'gone'],
    ] as const) {
      const original = file(id);
      void store.import(id, original).then((result) => results.push(result));
      await settle();
      original[how] = true;
      finish();
      await settle();
      expect(store.get(id)).toMatchObject({ local: true, unsaved: null, unreadable: false });
    }
    expect(results).toEqual(['changed', 'saved']);
    expect(leaving()).toBe(false);
  });

  it('while it is being uploaded is not said to be waiting for the connection', async () => {
    const device = await folder();
    const store = new MediaStore('p1');
    const original = file('a.png');
    expect(await store.import('a', original)).toBe('saved');
    await settle();
    // The browser ends a request whose file has gone as it ends one that lost its connection.
    const server = {
      probeMedia: () => Promise.resolve(new Response(null, { status: 404 })),
      putMedia: () => {
        for (const stored of device.files.values()) stored.gone = true;
        return Promise.reject(new TypeError('Failed to fetch'));
      },
    } as unknown as Server;
    store.setRemote({ projectId: 'p1', token: 't', canWrite: true, server });
    expect(await store.upload('a', 'image/png')).toBe('retry');
    expect(store.get('a').transferError).toBe('Upload interrupted');
    // Tried again it turns out what it was, and that is all that is left to say.
    expect(await store.upload('a', 'image/png')).toBe('retry');
    expect(store.get('a')).toMatchObject({ local: false, unreadable: true, transferError: null });
  });

  it('that only the page had asks for nothing any more', async () => {
    const device = await folder();
    device.full = true;
    const store = new MediaStore('p1');
    const original = file('a.png');
    expect(await store.import('a', original)).toBe('no-space');
    await settle();
    expect([store.unkept, leaving()]).toEqual([1, true]);
    original.gone = true;
    expect(await localBlob(store, 'a')).toBeNull();
    expect([store.unkept, leaving()]).toEqual([0, false]);
    expect(store.get('a')).toMatchObject({ local: false, unsaved: null, unreadable: true });
  });

  it('from the device is looked for once more there, and then given up for what the server has', async () => {
    const device = await folder();
    const store = new MediaStore('p1');
    await store.import('a', file('a.png'));
    await settle();
    expect(await localBlob(store, 'a')).toBe('xxxxxxxxxx');
    // Another tab has written it anew: what this one holds leads nowhere.
    device.files.get('a')!.gone = true;
    device.files.set('a', new Loose(['anew'], 'a'));
    expect(await localBlob(store, 'a')).toBe('anew');
    expect(store.get('a').local).toBe(true);
    // The browser cleared the folder away.
    const lost: string[] = [];
    store.onLost = (id) => lost.push(id);
    await device.removeEntry('a');
    await (await root.getDirectoryHandle('tandem')).removeEntry('p1');
    expect(await localBlob(store, 'a')).toBeNull();
    expect(lost).toEqual(['a']);
    expect(store.get('a')).toMatchObject({ local: false, unreadable: true });
    // Relinked, it goes to a folder that is there.
    expect(await store.import('a', file('a.png'))).toBe('saved');
    await settle();
    expect([...(await folder()).files.keys()]).toEqual(['a']);
    expect(store.get('a')).toMatchObject({ local: true, unreadable: false });
  });
});

describe('a file with a part that cannot be read', () => {
  const content = (): Uint8Array<ArrayBuffer> => new Uint8Array(1000).fill(120);
  const server = () => {
    const got: number[] = [];
    return {
      got,
      probeMedia: async () => new Response(null, { headers: { 'Upload-Offset': '0' } }),
      putMedia: async (...[, , , piece]: Parameters<Server['putMedia']>) => {
        got.push((await piece.body.arrayBuffer()).byteLength);
        return new Response(null, { headers: { 'Upload-Complete': '1' } });
      },
    };
  };
  const shares = (store: Store, to: object): void =>
    store.setRemote({ projectId: 'p1', token: 't', canWrite: true, server: to as Server });

  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));

  it('is not copied to the device again and again, and is told of once', async () => {
    const device = await folder();
    const store = new MediaStore('p1');
    const told: string[] = [];
    store.onPartUnread = (id) => told.push(id);
    const bad = new BadDisk(content(), { at: 700 });
    let saved: string | null = null;
    void store.import('a', bad).then((result) => (saved = result));
    await vi.advanceTimersByTimeAsync(2500);
    expect([saved, bad.asked, store.get('a').unsaved]).toEqual([null, 2, 'saving']);
    await vi.advanceTimersByTimeAsync(1000);
    expect([saved, bad.asked, told]).toEqual(['part', 3, ['a']]);
    // It goes on being used from memory, and leaving the page asks.
    expect(store.get('a')).toMatchObject({ local: true, unsaved: 'failed', partUnread: true });
    expect([store.unkept, store.savesLater, leaving()]).toEqual([1, false, true]);
    expect([...device.files.keys()]).toEqual([]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect([bad.asked, told]).toEqual([3, ['a']]);
    // Nor when the project is left and opened again.
    store.destroy();
    const again = new MediaStore('p1');
    await again.init(['a']);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(again.get('a')).toMatchObject({ local: true, unsaved: 'failed', partUnread: true });
    expect(bad.asked).toBe(3);
    // Shared with others now, it is said to be nothing they get. Once.
    again.onPartUnread = (id) => told.push(id);
    shares(again, server());
    for (let i = 0; i < 3; i++) expect(await again.upload('a', 'video/mp4')).toBe('failed');
    expect([bad.asked, told]).toEqual([3, ['a', 'a']]);
  });

  it('is copied when somebody asks for that and the disk gives it by then', async () => {
    const device = await folder();
    const store = new MediaStore('p1');
    const told: string[] = [];
    store.onPartUnread = (id) => told.push(id);
    const bad = new BadDisk(content(), { at: 700 });
    void store.import('a', bad);
    await vi.advanceTimersByTimeAsync(4000);
    const still = store.readAgain('a');
    expect(store.get('a')).toMatchObject({ partUnread: false, transferError: null, unsaved: 'saving' });
    await vi.advanceTimersByTimeAsync(4000);
    expect(await still).toBe(false);
    expect([bad.asked, told, store.get('a').partUnread]).toEqual([6, ['a', 'a'], true]);
    bad.heal();
    const now = store.readAgain('a');
    await vi.advanceTimersByTimeAsync(100);
    expect(await now).toBe(true);
    expect(store.get('a')).toMatchObject({ local: true, unsaved: null, partUnread: false });
    expect(device.files.get('a')!.size).toBe(1000);
  });

  it('is not sent, and the server is not taken for gone over it', async () => {
    const device = await folder();
    device.files.set('a', new BadDisk(content(), { at: 700 }) as unknown as Loose);
    const store = new MediaStore('p1');
    const told: string[] = [];
    store.onPartUnread = (id) => told.push(id);
    await store.init(['a']);
    const to = server();
    shares(store, to);
    const sent = store.upload('a', 'video/mp4');
    await vi.advanceTimersByTimeAsync(4000);
    expect(await sent).toBe('failed');
    expect([to.got, told]).toEqual([[], ['a']]);
    expect(store.get('a')).toMatchObject({
      uploading: null,
      partUnread: true,
      transferError: 'Part of this file can’t be read from the disk',
    });
    // The connection comes back, and everything that had failed is tried again. This is not.
    expect(await store.upload('a', 'video/mp4')).toBe('failed');
    expect(told).toEqual(['a']);
    (device.files.get('a') as unknown as BadDisk).heal();
    expect(await store.readAgain('a')).toBeNull();
    expect(await store.upload('a', 'video/mp4')).toBe('done');
    expect(to.got).toEqual([1000]);
    expect(store.get('a')).toMatchObject({ partUnread: false, transferError: null });
  });

  it('is sent from the copy that has been made of it meanwhile', async () => {
    const device = await folder();
    device.slow = true;
    const store = new MediaStore('p1');
    // The copy has all of it, and what the upload began with has not.
    const original = new BadDisk(content());
    void store.import('a', original);
    await vi.advanceTimersByTimeAsync(100);
    const to = server();
    shares(store, to);
    const bytes = vi.spyOn(original, 'slice');
    const readable = Object.assign(new Blob(['x']), {});
    bytes.mockImplementation((from = 0, till = 1) =>
      from === 0 && till === 1
        ? readable
        : Object.assign(new Blob([]), { arrayBuffer: () => Promise.reject(new Error('Bad place.')) }),
    );
    const sent = store.upload('a', 'video/mp4');
    await vi.advanceTimersByTimeAsync(100);
    device.held.get('a')!();
    await vi.advanceTimersByTimeAsync(4000);
    expect(await sent).toBe('retry');
    expect(store.get('a')).toMatchObject({ unsaved: null, partUnread: false });
    expect(await store.upload('a', 'video/mp4')).toBe('done');
    expect(to.got).toEqual([1000]);
  });

  it('is left alone while another file is tried again that the device had no room for', async () => {
    const device = await folder();
    const store = new MediaStore('p1');
    const bad = new BadDisk(content(), { at: 700 });
    void store.import('a', bad);
    await vi.advanceTimersByTimeAsync(4000);
    device.full = true;
    void store.import('b', file('b.png'));
    await vi.advanceTimersByTimeAsync(1000);
    device.full = false;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(store.get('b').unsaved).toBeNull();
    expect(bad.asked).toBe(3);
  });

  it('is not copied any more once the upload has come upon it', async () => {
    const device = await folder();
    device.full = true;
    const store = new MediaStore('p1');
    const told: string[] = [];
    store.onPartUnread = (id) => told.push(id);
    const bad = new BadDisk(content(), { at: 700 });
    void store.import('a', bad);
    await vi.advanceTimersByTimeAsync(100);
    expect(store.get('a')).toMatchObject({ unsaved: 'failed', partUnread: false });
    shares(store, server());
    const sent = store.upload('a', 'video/mp4');
    await vi.advanceTimersByTimeAsync(4000);
    expect(await sent).toBe('failed');
    device.full = false;
    await vi.advanceTimersByTimeAsync(600_000);
    expect([bad.asked, told, store.savesLater]).toEqual([3, ['a'], false]);
  });

  it('is told of once where the copy and the upload come upon it together', async () => {
    await folder();
    const store = new MediaStore('p1');
    const told: string[] = [];
    store.onPartUnread = (id) => told.push(id);
    shares(store, server());
    const bad = new BadDisk(content(), { at: 700 });
    const saved = store.import('a', bad);
    const sent = store.upload('a', 'video/mp4');
    await vi.advanceTimersByTimeAsync(8000);
    expect([await saved, await sent, bad.asked]).toEqual(['part', 'failed', 6]);
    expect(told).toEqual(['a']);
  });

  it('is nothing to speak of any more when all of it has been sent after all', async () => {
    await folder();
    const store = new MediaStore('p1');
    // The copy gives up at the third time, and the fourth, for the upload, is the first that goes well.
    const bad = new BadDisk(content(), { at: 700, fails: 3 });
    const to = server();
    let answer = (): void => {};
    const waits = new Promise<void>((go) => (answer = go));
    shares(store, { ...to, probeMedia: () => waits.then(to.probeMedia) });
    const saved = store.import('a', bad);
    const sent = store.upload('a', 'video/mp4');
    await vi.advanceTimersByTimeAsync(4000);
    expect(await saved).toBe('part');
    expect(store.get('a').partUnread).toBe(true);
    answer();
    await vi.advanceTimersByTimeAsync(100);
    expect([await sent, to.got]).toEqual(['done', [1000]]);
    expect(store.get('a')).toMatchObject({ partUnread: false, transferError: null });
  });

  it('is told from one that goes away while it is sent, which is said in plain words', async () => {
    const device = await folder();
    const loose = file('a.mp4', 1000);
    device.files.set('a', loose);
    const store = new MediaStore('p1');
    await store.init(['a']);
    const to = server();
    shares(store, {
      ...to,
      probeMedia: async () => {
        loose.gone = true;
        return to.probeMedia();
      },
    });
    expect(await store.upload('a', 'video/mp4')).toBe('retry');
    expect(store.get('a')).toMatchObject({ partUnread: false, transferError: 'Upload interrupted' });
  });
});

it('fetches a file whose copies go bad a few times and no more', async () => {
  const device = await folder();
  const store = new MediaStore('p1');
  const getMedia = vi.fn(async () => new Response('picture'));
  store.setRemote({ projectId: 'p1', token: 't', canWrite: true, server: { getMedia } as unknown as Server });
  const rounds: string[] = [];
  for (let i = 0; i < 6; i++) {
    rounds.push(await store.download('a', 7));
    // The disk gives nothing of it back.
    for (const stored of device.files.values()) stored.changed = true;
    expect(await localBlob(store, 'a')).toBeNull();
  }
  expect(rounds).toEqual(['done', 'done', 'done', 'failed', 'failed', 'failed']);
  expect(getMedia).toHaveBeenCalledTimes(3);
  // That is no word against any other file.
  expect(await store.download('b', 7)).toBe('done');
});

it('says how many files did not come along to a copy of the project', async () => {
  const device = await folder();
  const { copyProjectMedia } = await import('../src/session/mediaStore');
  const copy = await (await root.getDirectoryHandle('tandem')).getDirectoryHandle('p2');
  for (const name of ['a', 'b', 'c']) device.files.set(name, file(name));
  // `d` was never on this device, which is nothing new to anybody.
  expect(await copyProjectMedia('p1', 'p2', ['a', 'd'])).toBe(0);
  expect([...copy.files.keys()]).toEqual(['a']);
  copy.full = true;
  expect(await copyProjectMedia('p1', 'p2', ['a', 'b', 'c', 'd'])).toBe(2);
  expect([...copy.files.keys()]).toEqual(['a']);
  // Nor does one that only the page has, for the same want of room.
  device.full = true;
  expect(await new MediaStore('p1').import('e', file('e.png'))).toBe('no-space');
  expect(await copyProjectMedia('p1', 'p2', ['a', 'e'])).toBe(1);

  // One that is still on its way to the device is waited for.
  copy.full = device.full = false;
  device.slow = true;
  void new MediaStore('p1').import('f', file('f.png'));
  const copied = copyProjectMedia('p1', 'p2', ['f']);
  await settle();
  device.held.get('f')!();
  expect(await copied).toBe(0);
  expect([...copy.files.keys()]).toEqual(['a', 'f']);
});

describe('tidying up as a project opens', () => {
  it('takes what nothing refers to, but nothing while another tab has the project open', async () => {
    const device = await folder();
    for (const name of ['used', 'spare', 'spare.proxy', 'gone.part']) device.files.set(name, file(name));
    tabs = 2;
    await new MediaStore('p1').init(['used'], true);
    await settle();
    expect([...device.files.keys()]).toEqual(['used', 'spare', 'spare.proxy', 'gone.part']);
    tabs = 1;
    await new MediaStore('p1').init(['used'], true);
    await settle();
    expect([...device.files.keys()]).toEqual(['used']);
  });
});

describe('two tabs', () => {
  /** Two stores that hear each other, as over a BroadcastChannel. */
  function pair(): { a: Store; b: Store; said: TabNews['what'][] } {
    const a = new MediaStore('p1');
    const b = new MediaStore('p1');
    const said: TabNews['what'][] = [];
    a.onNews = (news) => {
      said.push(news.what);
      b.hear(news, 1);
    };
    return { a, b, said };
  }

  it('have a file from the moment one of them imports it, and the stored copy afterwards', async () => {
    const device = await folder();
    device.slow = true;
    const { b } = pair();
    const local: string[] = [];
    b.onLocal = (id) => local.push(id);
    // In a page of its own the other tab knows nothing of what this one is writing.
    b.hear({ what: 'lent', assetId: 'x', file: file('x.png') }, 7);
    expect(b.get('x')).toMatchObject({ local: true, unsaved: 'saving' });
    expect(b.savingProgress()).toEqual({ files: 1, share: null });
    expect(await localBlob(b, 'x')).toBe('xxxxxxxxxx');
    device.files.set('x', new Loose(['stored'], 'x'));
    b.hear({ what: 'media', assetId: 'x' }, 7);
    await settle();
    expect(b.get('x')).toMatchObject({ local: true, unsaved: null });
    expect(await localBlob(b, 'x')).toBe('stored');
    expect(b.savingProgress()).toBeNull();
    // It was usable all along, so nothing had to be opened anew.
    expect(local).toEqual(['x']);
  });

  it('take over what the other one had not brought to the device', async () => {
    const device = await folder();
    const { b } = pair();
    b.hear({ what: 'lent', assetId: 'x', file: file('x.png') }, 7);
    b.hear({ what: 'lent', assetId: 'y', file: file('y.png'), failed: true }, 7);
    b.hear({ what: 'lent', assetId: 'z', file: file('z.png') }, 8);
    expect(b.unkept).toBe(1);
    b.hear({ what: 'bye' }, 7);
    await settle();
    expect([...device.files.keys()].sort()).toEqual(['x', 'y']);
    expect(b.get('x').unsaved).toBeNull();
    expect(b.get('z').unsaved).toBe('saving');
  });

  it('are offered what is not on the device yet when they come', async () => {
    const device = await folder();
    device.slow = true;
    const { a, said } = pair();
    void a.import('x', file('x.png'));
    await settle();
    said.length = 0;
    a.hear({ what: 'hello' }, 2);
    expect(said).toEqual(['lent']);
    device.held.get('x')!();
    await settle();
    expect(said).toEqual(['lent', 'media']);
  });
});

it('leaves a device that the project was deleted from, and comes back to it when it is kept', async () => {
  const device = await folder();
  const store = new MediaStore('p1');
  await store.import('a', file('a.png'));
  await settle();
  store.leaveDevice();
  expect(store.get('a').local).toBe(false);
  expect(await store.import('b', file('b.png'))).toBe('failed');
  await settle();
  expect([...device.files.keys()]).toEqual(['a']);
  store.returnToDevice();
  await store.init(['a', 'b']);
  await settle();
  expect(store.get('a').local).toBe(true);
  // What came meanwhile is stored at once.
  expect(store.get('b')).toMatchObject({ local: true, unsaved: null });
  // Somebody deleted them before the person had decided to keep the project.
  await device.removeEntry('a');
  store.returnToDevice();
  await settle();
  expect(store.get('a')).toMatchObject({ local: false, unreadable: true });
});

it('stops the proxies that are being made, and says when none of them has a file open', async () => {
  const device = await folder();
  // A proxy that is never done, and lets go a moment after it was told to stop.
  class ProxyCancelled extends Error {
    override name = 'ProxyCancelled';
  }
  const made: string[] = [];
  vi.doMock('@tandem/engine', () => ({
    ProxyCancelled,
    createProxy: (source: File, _: unknown, { signal }: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        made.push(source.name);
        signal.addEventListener('abort', () => setTimeout(() => reject(new ProxyCancelled()), 5));
      }),
  }));
  try {
    const store = new MediaStore('p1');
    await store.import('a', file('a.mp4'));
    await store.import('b', file('b.mp4'));
    void store.buildProxy('a');
    void store.buildProxy('b');
    await vi.waitFor(() => expect(made).toEqual(['a']));
    expect([...device.files.keys()]).toContain('a.proxy');
    await store.stopProxies();
    expect([...device.files.keys()].sort()).toEqual(['a', 'b']);
    for (const id of ['a', 'b']) expect(store.get(id)).toMatchObject({ proxying: null, proxyError: null });
    expect(made).toEqual(['a']);
  } finally {
    vi.doUnmock('@tandem/engine');
  }
});
