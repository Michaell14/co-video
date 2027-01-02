/** One import is one step to undo, whatever goes on in the project while its files are read. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSET_DEFAULTS,
  hideArea,
  makeClip,
  ProjectStore,
  ReviewStore,
  type Asset,
  type Role,
} from '@tandem/core';
import { Refusal, probeFile } from '@tandem/engine';
import { importReports } from '../src/features/library/importReport';
import { asTheyCame } from '../src/features/library/pool';
import { setCurrentSession } from '../src/session/hooks';
import { atStake } from '../src/session/leaving';
import { Session } from '../src/session/session';
import { cmd } from '../src/state/commands';
import { PLACED_ON_OTHER } from '../src/state/hiding';
import { setFrame } from '../src/state/shape';
import { useUI } from '../src/state/ui';
import { toast } from '../src/ui/core';
import { fakeType } from '../../../packages/engine/test/fake-type';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));
vi.mock('@tandem/engine', async (original) => ({
  ...(await original<typeof import('@tandem/engine')>()),
  probeFile: vi.fn(),
}));

const said = (): string[] => vi.mocked(toast).mock.calls.map(([text]) => String(text));

/** The files that are being read, by name: each is read once the test says so, and is what it says. */
const reading = new Map<string, (what: Partial<Asset> | Refusal) => void>();
beforeEach(() => {
  // A title is measured when it is added.
  fakeType();
  vi.mocked(probeFile).mockImplementation(
    (file) =>
      new Promise((resolve, reject) =>
        reading.set(file.name, (what) => {
          if (what instanceof Refusal) reject(what);
          else
            resolve({
              asset: {
                ...ASSET_DEFAULTS,
                name: file.name,
                kind: 'image',
                width: 640,
                height: 360,
                ...what,
              },
              undecodable: { picture: false, sound: false },
            });
        }),
      ),
  );
});
/** Have the file called `name` read, and everything done that follows from it. */
async function read(name: string, what: Partial<Asset> | Refusal = {}): Promise<void> {
  await vi.waitFor(() => expect([...reading.keys()]).toContain(name));
  reading.get(name)!(what);
  reading.delete(name);
  await new Promise((resolve) => setTimeout(resolve));
}
/** The same for one that turns out to be of no use. */
const refuse = (name: string): Promise<void> => read(name, new Refusal(name, 'damaged'));
/** What the messages say that are up: the heading of each, and the files it names. */
const reported = (): [string, string[]][] =>
  importReports
    .get()
    .map(({ title, refused, flawed }) => [title, [...refused, ...flawed].flatMap(({ names }) => names)]);
const files = (...names: string[]): File[] => names.map((name) => new File([name], name));

/** A session that has a project with a title on V1, and what is needed to import into it. */
function open() {
  const store = new ProjectStore();
  store.initIfEmpty({ name: 'Trip' });
  const meta: { role: Role; user: { name: string } } = { role: 'owner', user: { name: 'Ada' } };
  const player = { getFrame: () => 0, getState: () => ({ range: null }), seek: () => {}, pause: () => {} };
  const state = { meta: { ...meta, player }, destroyed: false };
  const session = Object.assign(Object.create(Session.prototype) as Session, state, {
    store,
    review: new ReviewStore(),
    media: { connected: false, import: async () => 'saved', get: () => ({}) },
    getMeta: () => session.meta,
    canProxy: () => false,
    importing: new Set(),
  }) as unknown as Omit<Session, 'meta'> & typeof state;
  setCurrentSession(session as unknown as Session);
  cmd.addText({ content: 'Hello' });
  const title = Object.keys(store.get().clips)[0];
  const type = (opacity: number): void => store.commit([{ op: 'updateClip', id: title, patch: { opacity } }]);
  const pool = (): string[] =>
    Object.values(store.get().assets)
      .map((a) => a.name)
      .sort();
  /** The files on the timeline, in order. */
  const laid = (): string[] => {
    const { clips, assets } = store.get();
    return Object.values(clips)
      .filter((c) => c.assetId !== null)
      .sort((a, b) => a.start - b.start)
      .map((c) => assets[c.assetId!]?.name ?? 'a file that is gone');
  };
  return { store, session, title, type, pool, laid, opacity: () => store.get().clips[title]?.opacity };
}

afterEach(() => {
  vi.mocked(toast).mockClear();
  for (const { id } of importReports.get()) importReports.close(id);
  reading.clear();
  setCurrentSession(null);
  useUI.getState().set({ selection: [], seqPath: [], revealAsset: null });
});

describe('importing several files', () => {
  it('is one step, and the edits made while they are read are steps of their own', async () => {
    const { store, type, pool, opacity } = open();
    const done = cmd.importFiles(files('a.png', 'b.png', 'c.png'));
    await read('a.png');
    type(0.5);
    await read('b.png');
    type(0.4);
    await read('c.png');
    expect(await done).toHaveLength(3);
    expect(said()).toEqual(['Imported 3 files']);

    store.undo();
    expect([pool(), opacity()]).toEqual([['a.png', 'b.png', 'c.png'], 0.5]);
    store.undo();
    expect([pool(), opacity()]).toEqual([['a.png', 'b.png', 'c.png'], 1]);
    store.undo();
    expect([pool(), opacity()]).toEqual([[], 1]);
  });

  it('leaves a slider that is held while the first file comes one step', async () => {
    const { store, title, pool, opacity } = open();
    const slide = (value: number): void =>
      store.commit([{ op: 'updateClip', id: title, patch: { opacity: value } }], { merge: true });
    const done = cmd.importFiles(files('a.png', 'b.png'));
    store.beginGesture();
    slide(0.9);
    await read('a.png');
    slide(0.6);
    await read('b.png');
    slide(0.3);
    await done;
    store.undo();
    expect([pool(), opacity()]).toEqual([['a.png', 'b.png'], 1]);
    store.undo();
    expect([pool(), opacity()]).toEqual([[], 1]);
  });

  it('comes to its end when it is undone, and says how much is missing', async () => {
    const { store, title, pool } = open();
    const done = cmd.importFiles(files('a.png', 'b.png', 'c.png', 'd.png'));
    await read('a.png');
    store.undo();
    expect(pool()).toEqual([]);
    await read('b.png');
    expect(await done).toEqual([]);
    expect(said()).toEqual(['The import was undone, so 3 more files were not imported.']);
    expect(pool()).toEqual([]);
    // The step before it is still there, whole, and the import can be made again.
    store.redo();
    expect(pool()).toEqual(['a.png']);
    store.undo();
    store.undo();
    expect(store.get().clips[title]).toBeUndefined();
  });

  it('counts and hands on only what is there at the end', async () => {
    const { store, pool } = open();
    const done = cmd.importFiles(files('a.png', 'b.png'));
    await read('a.png');
    const [first] = Object.keys(store.get().assets);
    // Somebody else throws it out again.
    store.commit([{ op: 'removeAsset', id: first }], { undoable: false });
    await read('b.png');
    expect((await done).map((a) => a.name)).toEqual(['b.png']);
    expect(said()).toEqual(['Imported 1 file']);
    expect(pool()).toEqual(['b.png']);
  });

  it('goes no further once this person may not edit any more, or has left the project', async () => {
    const one = open();
    let done = cmd.importFiles(files('a.png', 'b.png'));
    await read('a.png');
    one.session.meta = { ...one.session.meta, role: 'viewer' };
    await read('b.png');
    await done;
    expect(one.pool()).toEqual(['a.png']);
    expect(said()[0]).toBe('You have view-only access to this project. 1 more file was not imported.');

    vi.mocked(toast).mockClear();
    const two = open();
    done = cmd.importFiles(files('a.png', 'b.png'));
    await read('a.png');
    two.session.destroyed = true;
    setCurrentSession(null);
    await read('b.png');
    await done;
    expect(two.pool()).toEqual(['a.png']);
    expect(said()).toEqual(['1 more file for “Trip” was not imported, because the project was closed.']);
  });

  it('reads three at a time, and takes them in the order they were chosen in', async () => {
    const { store, pool } = open();
    const steps = store.undoManager.undoStack.length;
    const done = cmd.importFiles(files('a.png', 'b.png', 'c.png', 'd.png', 'e.png'));
    await vi.waitFor(() => expect([...reading.keys()]).toEqual(['a.png', 'b.png', 'c.png']));
    // The first takes longest, and one of those behind it is of no use.
    await refuse('b.png');
    await read('c.png');
    expect([pool(), reported()]).toEqual([[], []]);
    expect([...reading.keys()]).toEqual(['a.png']);
    await read('a.png');
    expect(pool()).toEqual(['a.png', 'c.png']);
    await read('e.png');
    await read('d.png');
    const names = (await done).map((a) => a.name);
    expect(names).toEqual(['a.png', 'c.png', 'd.png', 'e.png']);
    // The pool goes by when each came: the first that was chosen is the newest of them.
    const { assets } = store.get();
    expect(asTheyCame(Object.values(assets)).map((a) => a.name)).toEqual(names);
    expect(reported()).toEqual([['4 of 5 files imported', ['b.png']]]);
    expect(store.undoManager.undoStack).toHaveLength(steps + 1);
    store.undo();
    expect(pool()).toEqual([]);
  });

  it('takes in the others when one cannot be taken in, and names it', async () => {
    const { session, pool } = open();
    // Thrown at once, and not told of later as of a file that could not be saved.
    session.media.import = (_, file) => {
      if (file.name === 'b.png') throw new Error('the storage is broken');
      return Promise.resolve('saved');
    };
    const done = cmd.importFiles(files('a.png', 'b.png', 'c.png', 'd.png'));
    for (const name of ['a.png', 'b.png', 'c.png', 'd.png']) await read(name);
    expect((await done).map((a) => a.name)).toEqual(['a.png', 'c.png', 'd.png']);
    expect(pool()).toEqual(['a.png', 'c.png', 'd.png']);
    expect(reported()).toEqual([['3 of 4 files imported', ['b.png']]]);
  });

  it('is asked about when the page is closed before the last one has been read', async () => {
    open();
    const done = cmd.importFiles(files('a.png', 'b.png'));
    await read('a.png');
    expect(atStake()).toEqual(['import']);
    await read('b.png');
    await done;
    expect(atStake()).toEqual([]);
  });
});

describe('files dropped on the timeline', () => {
  const spot = (store: ProjectStore) => {
    const track = Object.values(store.get().tracks).find((t) => t.kind === 'video' && t.order === 1)!;
    return { seq: store.looking(), trackId: track.id, frame: 40, ripple: false, linked: true, other: false };
  };

  it('are one step with their clips, and what was edited meanwhile is not in it', async () => {
    const { store, type, pool, laid, opacity } = open();
    const done = cmd.importFiles(files('a.png', 'b.png'), spot(store));
    await read('a.png');
    type(0.5);
    store.commit([{ op: 'setMarker', marker: { id: 'm', frame: 9, name: 'x', color: '#fff', note: '' } }]);
    const { clips } = store.get();
    await read('b.png');
    await done;
    expect(said()).toEqual(['Added 2 files to the timeline']);
    expect(Object.keys(store.get().clips)).toHaveLength(3);
    // The clips went by what was there at the end, so they are the first to go, with their files.
    store.undo();
    expect(store.get().clips).toEqual(clips);
    expect([pool(), opacity(), Object.keys(store.get().markers)]).toEqual([[], 0.5, ['m']]);
    store.undo();
    store.undo();
    expect(opacity()).toBe(1);
    store.redo();
    store.redo();
    store.redo();
    expect(pool()).toEqual(['a.png', 'b.png']);
    expect(laid()).toEqual(['a.png', 'b.png']);
  });

  it('leave a clip its file that was made of it while the others were read', async () => {
    const { store, pool, laid } = open();
    const done = cmd.importFiles(files('a.png', 'b.png'), spot(store));
    await read('a.png');
    cmd.addAsset(Object.values(store.get().assets)[0]);
    const byHand = store.get().clips;
    expect(laid()).toEqual(['a.png']);
    await read('b.png');
    await done;
    expect(laid()).toHaveLength(3);
    // First the clips go that came last, then the one that was made by hand, and then the files.
    store.undo();
    expect(store.get().clips).toEqual(byHand);
    expect([pool(), laid()]).toEqual([['a.png', 'b.png'], ['a.png']]);
    store.undo();
    expect([pool(), laid()]).toEqual([['a.png', 'b.png'], []]);
    store.undo();
    expect(pool()).toEqual([]);
  });

  it('are not laid down when the import was undone, nor where a file is gone again', async () => {
    const { store, title, laid } = open();
    let done = cmd.importFiles(files('a.png', 'b.png'), spot(store));
    await read('a.png');
    store.undo();
    await read('b.png');
    await done;
    expect(Object.keys(store.get().clips)).toEqual([title]);

    done = cmd.importFiles(files('a.png', 'b.png'), spot(store));
    await read('a.png');
    const [first] = Object.keys(store.get().assets);
    store.commit([{ op: 'removeAsset', id: first }], { undoable: false });
    await read('b.png');
    await done;
    expect(laid()).toEqual(['b.png']);
  });

  it('are one step with the captions that were dropped along with them', async () => {
    const { store, title, pool } = open();
    const srt = new File(['1\n00:00:01,000 --> 00:00:02,000\nHi there\n'], 'x.srt');
    const done = cmd.importFiles([srt, ...files('a.png')], spot(store));
    await read('a.png');
    await done;
    expect(Object.keys(store.get().clips)).toHaveLength(3);
    store.undo();
    expect(pool()).toEqual([]);
    expect(Object.keys(store.get().clips)).toEqual([title]);
  });

  it('come with captions whose letters are read as the program wrote them', async () => {
    const { store } = open();
    const text = '1\r\n00:00:01,000 --> 00:00:02,000\r\nSchöne Grüße\r\n';
    const latin = Uint8Array.from(text, (c) => c.charCodeAt(0));
    const wide = Uint8Array.from([0xfeff, ...latin].flatMap((n) => [n & 255, n >> 8]));
    await cmd.importFiles([new File([latin], 'old.srt'), new File([wide], 'notepad.SRT')]);
    const captions = Object.values(store.get().clips).filter((c) => c.start === 30);
    expect(captions.map((c) => c.text!.content)).toEqual(['Schöne Grüße', 'Schöne Grüße']);
  });

  it('come with captions that are made to fit when the frame gets another shape meanwhile', async () => {
    const { store, session, laid } = open();
    const words = 'A line that is a good deal too long for an upright frame to have it';
    const srt = new File([`1\n00:00:01,000 --> 00:00:02,000\n${words}\n`], 'x.srt');
    /** The frame, the size of the caption in it, and the files on the timeline. */
    const now = () => {
      const caption = Object.values(store.get().clips).find((c) => c.text?.content === words);
      const { width, height } = store.get().settings;
      return [`${width}x${height}`, caption && +caption.text!.size.toFixed(3), laid()];
    };
    const wide = '1920x1080';
    const tall = '1080x1920';
    const drop = async (at?: ReturnType<typeof spot>) => {
      const done = cmd.importFiles([srt, ...files('a.png')], at);
      await vi.waitFor(() => expect(now()).toEqual([wide, 0.05, []]));
      expect(await setFrame(session as unknown as Session, { width: 1080, height: 1920 })).toMatchObject({
        titles: 0,
        captions: 1,
      });
      await read('a.png');
      await done;
      return now()[1] as number;
    };
    const back = () => (store.undo(), now());
    const again = () => (store.redo(), now());

    // The new frame goes by the captions, so the files are laid down in a step after it.
    const small = await drop(spot(store));
    expect(small).toBeLessThan(0.045);
    expect(now()).toEqual([tall, small, ['a.png']]);
    const steps = [
      [tall, small, []],
      [wide, 0.05, []],
      [wide, undefined, []],
    ];
    expect([back(), back(), back()]).toEqual(steps);
    expect([again(), again(), again()]).toEqual([steps[1], steps[0], [tall, small, ['a.png']]]);
    for (const _ of steps) back();

    // Taken into the pool alone, the import stays the step it was, before the frame.
    expect(await drop()).toBe(small);
    expect([back(), back()]).toEqual(steps.slice(1));
    expect([again(), again()]).toEqual([steps[1], steps[0]]);
  });

  it('are laid down without those that are of no use, which are named once and leave nothing to undo', async () => {
    const { store, title, pool, laid } = open();
    const steps = store.undoManager.undoStack.length;
    const done = cmd.importFiles(files('a.png', 'b.png', 'c.mp4'), spot(store));
    await read('a.png');
    await refuse('b.png');
    // This one was cut off: it is laid down as long as it was meant to be.
    await read('c.mp4', { kind: 'video', hasVideo: true, duration: 4, videoEnds: 1.5 });
    await done;
    expect(laid()).toEqual(['a.png', 'c.mp4']);
    const film = Object.values(store.get().clips).find((c) => c.name === 'c.mp4')!;
    expect(film.duration).toBe(120);
    expect(reported()).toEqual([['2 of 3 files imported', ['b.png', 'c.mp4']]]);
    expect(said()).toEqual(['Added 2 files to the timeline']);
    store.undo();
    expect([pool(), Object.keys(store.get().clips)]).toEqual([[], [title]]);
    expect(store.undoManager.undoStack).toHaveLength(steps);
  });
});

describe('an import in which not all goes well', () => {
  it('is no step to undo when nothing came of it', async () => {
    const { store, title } = open();
    const steps = store.undoManager.undoStack.length;
    const done = cmd.importFiles([...files('a.png', 'b.png'), new File(['nothing'], 'c.srt')]);
    await refuse('a.png');
    await refuse('b.png');
    expect(await done).toEqual([]);
    expect(reported()).toEqual([['None of the 3 files was imported', ['c.srt', 'a.png', 'b.png']]]);
    expect(said()).toEqual([]);
    expect(store.undoManager.undoStack).toHaveLength(steps);
    store.undo();
    expect(store.get().clips[title]).toBeUndefined();
  });

  it('is told of as far as it came when it is undone', async () => {
    const { store } = open();
    const done = cmd.importFiles(files('a.png', 'b.png', 'c.png', 'd.png'));
    await read('a.png');
    await refuse('b.png');
    store.undo();
    await read('c.png');
    expect(await done).toEqual([]);
    expect(reported()).toEqual([['The file was not imported', ['b.png']]]);
    expect(said()).toEqual(['The import was undone, so 2 more files were not imported.']);
  });

  it('is told of as far as it came when the project is left, by the name of that', async () => {
    let it = open();
    let done = cmd.importFiles(files('a.png', 'b.png', 'c.png', 'd.png'));
    await read('a.png');
    await refuse('b.png');
    it.session.destroyed = true;
    setCurrentSession(null);
    await read('c.png');
    await done;
    expect(reported()).toEqual([['1 of 2 files imported into “Trip”', ['b.png']]]);
    expect(said()).toEqual(['2 more files for “Trip” were not imported, because the project was closed.']);

    // The last of them is refused after the project was left: there is nothing more to come.
    importReports.close(importReports.get()[0].id);
    vi.mocked(toast).mockClear();
    it = open();
    done = cmd.importFiles(files('a.png'));
    it.session.destroyed = true;
    setCurrentSession(null);
    await refuse('a.png');
    await done;
    expect(reported()).toEqual([['The file was not imported into “Trip”', ['a.png']]]);
    expect(said()).toEqual([]);
  });

  it('has one message, whatever becomes of the messages about others meanwhile', async () => {
    open();
    let done = cmd.importFiles(files('a.png'));
    await refuse('a.png');
    await done;
    // The message about the first is closed while the next is read, which has one of its own.
    done = cmd.importFiles(files('b.png', 'c.png'));
    await read('b.png');
    importReports.close(importReports.get()[0].id);
    await refuse('c.png');
    await done;
    expect(reported()).toEqual([['1 of 2 files imported', ['c.png']]]);
    expect(said()).toEqual([]);

    // Of two at the same time, the one in which all goes well says so all the same.
    done = cmd.importFiles(files('d.png', 'e.png'));
    const other = cmd.importFiles(files('f.png'));
    await read('d.png');
    await refuse('f.png');
    await other;
    await read('e.png');
    await done;
    expect(reported().at(-1)).toEqual(['The file was not imported', ['f.png']]);
    expect(said()).toEqual(['Imported 2 files']);
  });
});

describe('replacing a file', () => {
  /** A project with a picture that has a clip, and the picture is about to be replaced by `new.png`. */
  async function replacing() {
    const all = open();
    const done = cmd.importFiles(files('old.png'));
    await read('old.png');
    const [old] = await done;
    vi.mocked(toast).mockClear();
    return { ...all, old, replaced: all.session.replaceAsset(old.id, files('new.png')[0]) };
  }

  it('is under way until the new one has been read: the page asks, and publishing waits', async () => {
    const { session, pool, replaced } = await replacing();
    expect(atStake()).toEqual(['import']);
    expect((session as unknown as { importing: Set<unknown> }).importing.size).toBe(1);
    await read('new.png');
    await replaced;
    expect(atStake()).toEqual([]);
    expect((session as unknown as { importing: Set<unknown> }).importing.size).toBe(0);
    expect(pool()).toEqual(['new.png']);
    expect(said()).toEqual(['Replaced “old.png” with “new.png”.']);
  });

  it('says so when something is hidden in it: the area was placed on the other one', async () => {
    const { store, old, replaced } = await replacing();
    const [lane] = Object.keys(store.get().tracks);
    const clip = makeClip('image', lane, { id: 'pic', assetId: old.id, start: 500, duration: 60 });
    store.commit([{ op: 'addClip', clip }]);
    store.commit(hideArea(store.get(), 'pic', 500).edits);
    await read('new.png');
    const now = (await replaced)!;
    expect(said()).toEqual(['Replaced “old.png” with “new.png”.', PLACED_ON_OTHER]);
    // The same for one clip alone that gets another file from the pool, and not when it is the one it has.
    vi.mocked(toast).mockClear();
    store.commit([{ op: 'addAsset', asset: { ...now, id: 'third', name: 'third.png' } }]);
    cmd.replaceClip('pic', now.id);
    expect(said()).toEqual([]);
    cmd.replaceClip('pic', 'third');
    expect(said()).toEqual([PLACED_ON_OTHER]);
  });

  it('comes to nothing where the project, the access or the file went meanwhile, and says so', async () => {
    let it = await replacing();
    it.session.destroyed = true;
    await read('new.png');
    expect(await it.replaced).toBeNull();
    expect(it.pool()).toEqual(['old.png']);
    expect(said()).toEqual(['“old.png” in “Trip” was not replaced, because the project was closed.']);

    it = await replacing();
    it.session.meta = { ...it.session.meta, role: 'viewer' };
    await read('new.png');
    expect(await it.replaced).toBeNull();
    expect(it.pool()).toEqual(['old.png']);
    expect(said()).toEqual(['You have view-only access to this project. “old.png” was not replaced.']);

    it = await replacing();
    it.store.commit([{ op: 'removeAsset', id: it.old.id }], { undoable: false });
    await read('new.png');
    expect(await it.replaced).toBeNull();
    expect(it.pool()).toEqual([]);
    expect(said()).toEqual(['“old.png” was taken out of the project meanwhile, so it was not replaced.']);
  });

  it('has one message where the new one is not as it should be either', async () => {
    const { replaced } = await replacing();
    await read('new.png', { kind: 'image', duration: 4, videoEnds: 1.5 });
    await replaced;
    expect(reported()).toEqual([['“old.png” was replaced, with a problem', ['new.png']]]);
    expect(said()).toEqual([]);
  });
});
