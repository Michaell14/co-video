import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  emptyProject,
  makeClip,
  makeTrack,
  type Asset,
  type Edit,
  type Project,
} from '@tandem/core';
import type { TransferResult } from '../src/session/mediaStore';
import { Session } from '../src/session/session';
import { withinRoom } from '../src/session/roomHere';
import {
  byUrgency,
  keepUploads,
  LOOKS_INSIDE,
  soonestFirst,
  TransferQueue,
  TRANSFER_SLOTS,
  type Transfer,
} from '../src/session/transfers';

/** A runner whose transfers finish when the test says so. */
function runner() {
  const started: string[] = [];
  const open = new Map<string, (r: TransferResult) => void>();
  const run = (t: Transfer): Promise<TransferResult> => {
    const key = `${t.kind}:${t.assetId}`;
    started.push(key);
    return new Promise((resolve) => open.set(key, resolve));
  };
  const finish = async (key: string, result: TransferResult): Promise<void> => {
    const resolve = open.get(key);
    if (!resolve) throw new Error(`${key} is not running`);
    open.delete(key);
    resolve(result);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { started, open, run, finish };
}

const downloads = (n: number): Transfer[] =>
  Array.from({ length: n }, (_, i) => ({ kind: 'download' as const, assetId: `d${i}` }));

describe('TransferQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('leaves connections free: a few transfers at a time, in the order given', async () => {
    const r = runner();
    const q = new TransferQueue(r.run);
    q.want([
      ...downloads(9),
      { kind: 'upload', assetId: 'u0' },
      { kind: 'upload', assetId: 'u1' },
      { kind: 'upload', assetId: 'u2' },
    ]);
    expect(r.started).toEqual(['download:d0', 'download:d1', 'upload:u0', 'upload:u1']);
    expect(r.open.size).toBe(TRANSFER_SLOTS.download + TRANSFER_SLOTS.upload);
    expect(r.open.size).toBeLessThanOrEqual(4);

    await r.finish('download:d0', 'done');
    expect(r.started.at(-1)).toBe('download:d2');
    await r.finish('upload:u1', 'done');
    expect(r.started.at(-1)).toBe('upload:u2');
    expect(r.open.size).toBe(4);
    q.stop();
  });

  it('does not start a finished transfer again while it is still on the list', async () => {
    const r = runner();
    const q = new TransferQueue(r.run);
    q.want(downloads(1));
    await r.finish('download:d0', 'done');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(r.started).toEqual(['download:d0']);
    q.stop();
  });

  it('tries a failed transfer again by itself, waiting longer each time', async () => {
    const r = runner();
    const q = new TransferQueue(r.run);
    q.want(downloads(1));
    await r.finish('download:d0', 'retry');
    expect(r.started).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1900);
    expect(r.started).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(r.started).toHaveLength(2);

    await r.finish('download:d0', 'retry');
    await vi.advanceTimersByTimeAsync(3900);
    expect(r.started).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(200);
    expect(r.started).toHaveLength(3);

    await r.finish('download:d0', 'done');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(r.started).toHaveLength(3);
    q.stop();
  });

  it('never waits longer than a minute between attempts', async () => {
    const r = runner();
    const q = new TransferQueue(r.run);
    q.want(downloads(1));
    for (let i = 0; i < 12; i++) {
      await r.finish('download:d0', 'retry');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(r.started).toHaveLength(i + 2);
    }
    q.stop();
  });

  it('a waiting transfer does not hold up the ones behind it', async () => {
    const r = runner();
    const q = new TransferQueue(r.run, { upload: 1, download: 1, check: 1 });
    q.want(downloads(3));
    await r.finish('download:d0', 'retry');
    expect(r.started).toEqual(['download:d0', 'download:d1']);
    await r.finish('download:d1', 'done');
    expect(r.started).toEqual(['download:d0', 'download:d1', 'download:d2']);
    q.stop();
  });

  it('asks the server about one file at a time, beside the transfers and not behind them', async () => {
    const r = runner();
    const q = new TransferQueue(r.run);
    const checks: Transfer[] = ['c0', 'c1', 'c2'].map((assetId) => ({ kind: 'check', assetId }));
    q.want([...downloads(3), ...checks]);
    expect(r.started).toEqual(['download:d0', 'download:d1', 'check:c0']);

    // No answer: asked again later, and the next question does not wait for that.
    await r.finish('check:c0', 'retry');
    expect(r.started.at(-1)).toBe('check:c1');
    await r.finish('check:c1', 'done');
    expect(r.started.at(-1)).toBe('check:c2');
    await r.finish('check:c2', 'done');
    await vi.advanceTimersByTimeAsync(2100);
    expect(r.started.filter((key) => key.startsWith('check:'))).toEqual([
      'check:c0',
      'check:c1',
      'check:c2',
      'check:c0',
    ]);
    q.stop();
  });

  it('retries at once when asked: everything, or one asset', async () => {
    const r = runner();
    const q = new TransferQueue(r.run);
    q.want(downloads(2));
    await r.finish('download:d0', 'retry');
    await r.finish('download:d1', 'retry');
    expect(r.started).toHaveLength(2);
    q.retryNow('d1');
    expect(r.started).toEqual(['download:d0', 'download:d1', 'download:d1']);
    q.retryNow();
    expect(r.started.at(-1)).toBe('download:d0');
    q.stop();
  });

  it('leaves a refused transfer alone until someone asks for it again', async () => {
    const r = runner();
    const q = new TransferQueue(r.run);
    q.want(downloads(1));
    await r.finish('download:d0', 'failed');
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(r.started).toHaveLength(1);
    q.retryNow();
    expect(r.started).toHaveLength(2);
    q.stop();
  });

  it('treats a transfer that throws as one to retry', async () => {
    let calls = 0;
    const q = new TransferQueue(() => {
      calls++;
      return Promise.reject(new Error('boom'));
    });
    q.want(downloads(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(2100);
    expect(calls).toBe(2);
    q.stop();
  });

  it('forgets what is no longer wanted and stops for good when told to', async () => {
    const r = runner();
    const q = new TransferQueue(r.run);
    q.want(downloads(1));
    await r.finish('download:d0', 'retry');
    q.want([]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(r.started).toHaveLength(1);

    q.want(downloads(3));
    q.stop();
    await r.finish('download:d0', 'done');
    q.want(downloads(3));
    expect(r.started).toEqual(['download:d0', 'download:d0', 'download:d1']);
  });
});

describe('byUrgency', () => {
  const asset = (id: string, createdAt: number): Asset => ({
    ...ASSET_DEFAULTS,
    id,
    name: id,
    kind: 'video',
    createdAt,
  });
  const v1 = makeTrack('video', 0);
  const assets = [
    asset('pool-old', 1),
    asset('far', 2),
    asset('under', 3),
    asset('near', 4),
    asset('pool-new', 5),
  ];
  const p = applyEdits(emptyProject(), [
    { op: 'addTrack', track: v1 },
    ...assets.map((a) => ({ op: 'addAsset' as const, asset: a })),
    { op: 'addClip', clip: makeClip('video', v1.id, { assetId: 'far', start: 900, duration: 30 }) },
    { op: 'addClip', clip: makeClip('video', v1.id, { assetId: 'under', start: 90, duration: 30 }) },
    { op: 'addClip', clip: makeClip('video', v1.id, { assetId: 'near', start: 120, duration: 30 }) },
    { op: 'addClip', clip: makeClip('video', v1.id, { assetId: 'far', start: 0, duration: 10 }) },
  ]);
  const order = (playhead: number): string[] =>
    Object.values(p.assets)
      .sort(byUrgency(p, playhead))
      .map((a) => a.id);

  it('puts what is under the playhead first, then what is nearest, then the pool', () => {
    expect(order(100)).toEqual(['under', 'near', 'far', 'pool-old', 'pool-new']);
  });

  it('follows the playhead', () => {
    expect(order(905)).toEqual(['far', 'near', 'under', 'pool-old', 'pool-new']);
    expect(order(0)).toEqual(['far', 'under', 'near', 'pool-old', 'pool-new']);
  });
});

describe('how much is looked through to put files in order', () => {
  const asset = (id: string, createdAt: number): Asset => ({
    ...ASSET_DEFAULTS,
    id,
    name: id,
    kind: 'video',
    createdAt,
  });
  const files: Edit[] = ['deep', 'far', 'near', 'pool'].map((id, i) => ({
    op: 'addAsset',
    asset: asset(id, i),
  }));

  /** `p` with every timeline counting how often one of its clips is taken in hand. */
  function counted(p: Project): { p: Project; looks: { main: number; inside: number } } {
    const looks = { main: 0, inside: 0 };
    const watch = (clips: Project['clips'], where: keyof typeof looks) =>
      new Proxy(clips, {
        get: (target, key) => {
          if (typeof key === 'string' && Object.hasOwn(target, key)) looks[where]++;
          return Reflect.get(target, key) as unknown;
        },
      });
    const sequences = Object.fromEntries(
      Object.entries(p.sequences).map(([id, s]) => [id, { ...s, clips: watch(s.clips, 'inside') }]),
    );
    return { p: { ...p, clips: watch(p.clips, 'main'), sequences }, looks };
  }

  const sequence = (id: string): Edit[] => [
    { op: 'addSequence', sequence: { id, name: id, createdAt: 1 } },
    { op: 'addTrack', track: { ...makeTrack('video', 0), id: `${id}-v`, seq: id } },
  ];

  it('stops inside a compound clip that is cut into hundreds of pieces, nearest pieces first', () => {
    const edits: Edit[] = [...files, { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v' } }];
    edits.push(...sequence('long'));
    // 2,500 clips inside, and 500 pieces of the compound clip that shows them.
    for (let i = 0; i < 2500; i++)
      edits.push({
        op: 'addClip',
        clip: makeClip('video', 'long-v', { id: `c${i}`, assetId: 'deep', start: i * 10, duration: 10 }),
      });
    for (let i = 0; i < 500; i++)
      edits.push({
        op: 'addClip',
        clip: makeClip('video', 'v', {
          id: `p${i}`,
          seqId: 'long',
          start: i * 50,
          duration: 50,
          sourceIn: (i * 50) / 30,
        }),
      });
    edits.push(
      {
        op: 'addClip',
        clip: makeClip('video', 'v', { id: 'x', assetId: 'near', start: 30_000, duration: 9 }),
      },
      {
        op: 'addClip',
        clip: makeClip('video', 'v', { id: 'y', assetId: 'far', start: 90_000, duration: 9 }),
      },
    );
    const { p, looks } = counted(applyEdits(emptyProject(), edits));
    const sort = byUrgency(p, 24_900);
    // The clips of the open timeline are all taken in hand, and none of them again and again. The
    // ones inside are up to the limit, and then once more each as something the project uses.
    expect(looks.main).toBeLessThanOrEqual(3 * 502);
    expect(looks.inside).toBeLessThanOrEqual(LOOKS_INSIDE + 2 * 2500);
    const order = Object.values(p.assets)
      .sort(sort)
      .map((a) => a.id);
    // The playhead is on the last piece but one, which is looked into before the 498 ahead of it.
    expect(order).toEqual(['deep', 'near', 'far', 'pool']);
  });

  it('stops where compound clips lie inside each other, many on every level', () => {
    const edits: Edit[] = [...files, { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v' } }];
    const names = ['one', 'two', 'three', 'four'];
    for (const name of names) edits.push(...sequence(name));
    edits.push({
      op: 'addClip',
      clip: makeClip('video', 'four-v', { id: 'file', assetId: 'deep', start: 0, duration: 250 }),
    });
    // 25 of the next on every level: 25⁴ ways down to the file.
    ['v', ...names.slice(0, 3).map((name) => `${name}-v`)].forEach((track, level) => {
      for (let i = 0; i < 25; i++)
        edits.push({
          op: 'addClip',
          clip: makeClip('video', track, {
            id: `${track}${i}`,
            seqId: names[level],
            start: i * 10,
            duration: 10,
            sourceIn: (i * 10) / 30,
          }),
        });
    });
    const { p, looks } = counted(applyEdits(emptyProject(), edits));
    const sort = byUrgency(p, 0);
    expect(looks.inside).toBeLessThanOrEqual(LOOKS_INSIDE + 1000);
    expect(
      Object.values(p.assets)
        .sort(sort)
        .map((a) => a.id)[0],
    ).toBe('deep');
  });

  it('looks at nothing for fewer than two transfers, and orders the ones there are', () => {
    const v = { ...makeTrack('video', 0), id: 'v' };
    const { p, looks } = counted(
      applyEdits(emptyProject(), [
        ...files,
        { op: 'addTrack', track: v },
        { op: 'addClip', clip: makeClip('video', 'v', { assetId: 'far', start: 900, duration: 30 }) },
        { op: 'addClip', clip: makeClip('video', 'v', { assetId: 'near', start: 90, duration: 30 }) },
      ]),
    );
    const up = (assetId: string): Transfer => ({ kind: 'upload', assetId });
    expect(soonestFirst([], p, 0)).toEqual([]);
    expect(soonestFirst([up('far')], p, 0)).toEqual([up('far')]);
    expect(looks).toEqual({ main: 0, inside: 0 });
    const down: Transfer = { kind: 'download', assetId: 'near' };
    expect(soonestFirst([up('pool'), up('far'), down], p, 0)).toEqual([down, up('far'), up('pool')]);
  });

  it('looks at every clip of the open timeline, however many there are', () => {
    const p = applyEdits(emptyProject(), [
      ...files,
      { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v' } },
    ]);
    const many = LOOKS_INSIDE + 1;
    const clips = Object.fromEntries(
      Array.from({ length: many }, (_, i) => {
        // The last one of them is the one at the playhead.
        const start = (many - 1 - i) * 10;
        const assetId = i === many - 1 ? 'near' : 'far';
        return [`c${i}`, makeClip('video', 'v', { id: `c${i}`, assetId, start: start + 10, duration: 10 })];
      }),
    );
    clips.c0 = { ...clips.c0, start: 5_000_000 };
    expect(
      Object.values(p.assets)
        .sort(byUrgency({ ...p, clips }, 10))
        .map((a) => a.id),
    ).toEqual(['near', 'far', 'deep', 'pool']);
  });

  it('is what the project hands its transfers on by', () => {
    const p = applyEdits(emptyProject(), [
      ...files,
      { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v' } },
      { op: 'addClip', clip: makeClip('video', 'v', { assetId: 'far', start: 900, duration: 30 }) },
      { op: 'addClip', clip: makeClip('video', 'v', { assetId: 'near', start: 90, duration: 30 }) },
    ]);
    const want = vi.fn<(wanted: Transfer[]) => void>();
    const told = vi.fn<(files: string[]) => void>();
    const session = Object.assign(Object.create(Session.prototype) as object, {
      store: { get: () => p },
      media: { connected: true, get: (id: string) => ({ local: id !== 'near', downloading: null }) },
      meta: { player: { getFrame: () => 100 }, role: 'owner', newer: false },
      notHeld: new Set<string>(),
      transfers: { want },
      outgoing: { want: told },
    });
    (session as unknown as { syncMedia(): void }).syncMedia();
    expect(want.mock.calls.map(([wanted]) => wanted.map((t) => `${t.kind} ${t.assetId}`))).toEqual([
      ['check near', 'upload far', 'upload deep', 'upload pool'],
    ]);
    // The others are told of what goes up, and of what waits for its turn as well.
    expect(told.mock.calls).toEqual([[['far', 'deep', 'pool']]]);
  });
});

describe('copies of the files of a project', () => {
  const GIB = 1024 ** 3;
  const file = (id: string, gib: number): Asset => ({
    ...ASSET_DEFAULTS,
    kind: 'video',
    id,
    name: id,
    size: gib * GIB,
    uploaded: true,
  });
  const files = Object.fromEntries(
    [file('here', 3), file('soon', 3), file('large', 3.9), file('small', 1), file('late', 3)].map((a) => [
      a.id,
      a,
    ]),
  );
  const wanted = ['soon', 'large', 'small', 'late'];

  it('are made of the most urgent ones, for as much as is to be taken up here', () => {
    const isHere = (id: string): boolean => id === 'here';
    expect([...withinRoom(wanted, files, isHere, 10 * GIB)]).toEqual(['soon', 'large']);
    // One that is too large leaves the room to a smaller one.
    expect([...withinRoom(wanted, files, isHere, 8 * GIB)]).toEqual(['soon', 'small']);
    expect([...withinRoom(wanted, files, isHere, Infinity)]).toEqual(wanted);
    // Whoever wrote the project wrote the sizes, too.
    const lies = { ...files, small: file('small', -1000), soon: file('soon', 0) };
    expect([...withinRoom(['small', 'soon', 'large'], lies, isHere, 10 * GIB)]).toEqual(['small']);
  });

  it('are bounded in a project from somebody else’s computer, and not in one’s own', () => {
    const many = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`f${i}`, file(`f${i}`, 3)]));
    const p = { ...emptyProject(), assets: many };
    const wantedFrom = (whose: 'mine' | 'theirs' | 'home'): number => {
      const want = vi.fn<(wanted: Transfer[]) => void>();
      const session = Object.assign(Object.create(Session.prototype) as object, {
        store: { get: () => p },
        media: { connected: true, get: () => ({ local: false, downloading: null }) },
        meta: { player: null, role: 'viewer', newer: false },
        notHeld: new Set<string>(),
        transfers: { want },
        outgoing: { want: vi.fn() },
      });
      Object.defineProperty(session, 'whereabouts', { value: { whose, by: null } });
      (session as unknown as { syncMedia(): void }).syncMedia();
      return want.mock.lastCall![0].length;
    };
    expect(wantedFrom('mine')).toBe(9);
    expect(wantedFrom('home')).toBe(9);
    expect(wantedFrom('theirs')).toBe(3);
  });
});

describe('keepUploads', () => {
  const asset = (id: string, uploaded: boolean): Asset => ({
    ...ASSET_DEFAULTS,
    kind: 'video',
    id,
    name: id,
    uploaded,
  });
  const project = (...assets: Asset[]) =>
    applyEdits(
      emptyProject(),
      assets.map((a) => ({ op: 'addAsset' as const, asset: a })),
    );
  const flags = (p: ReturnType<typeof project>): Record<string, boolean> =>
    Object.fromEntries(Object.values(p.assets).map((a) => [a.id, a.uploaded]));

  it('does not take back an upload that finished after the snapshot was taken', () => {
    const open = project(asset('finished-since', true), asset('still-local', false));
    const version = project(asset('finished-since', false), asset('still-local', false));
    expect(flags(keepUploads(version, open))).toEqual({ 'finished-since': true, 'still-local': false });
  });

  it('believes a snapshot that knows of an upload, also for an asset the open project has lost', () => {
    const open = project(asset('kept', false));
    const version = project(asset('kept', true), asset('removed-since', true), asset('never-up', false));
    expect(flags(keepUploads(version, open))).toEqual({
      kept: true,
      'removed-since': true,
      'never-up': false,
    });
  });

  it('changes nothing else and neither of its arguments', () => {
    const open = project(asset('a', true));
    const version = project(asset('a', false));
    const next = keepUploads(version, open);
    expect(version.assets.a.uploaded).toBe(false);
    expect({ ...next, assets: null }).toEqual({ ...version, assets: null });
    expect(next.assets.a).toEqual({ ...version.assets.a, uploaded: true });
  });
});
