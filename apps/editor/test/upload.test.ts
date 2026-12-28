/**
 * The editor's uploader against the server it uploads to. `MediaStore.upload` is the real one and
 * so is the server, started in this process; only the page's `fetch` and the device's storage are
 * stood in for. An upload is judged by what the server holds and serves afterwards, not only by
 * what the uploader said of itself: a file is uploaded when someone else can fetch it.
 */
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { useServers } from '../../server/test/helpers';
import type { Api, Project } from '../../server/test/helpers';
import { MediaStore, whyNotSent, whyNotTaken } from '../src/session/mediaStore';
import type { MediaStatus, TransferResult } from '../src/session/mediaStore';

// Every request carries as much as the last here. How that goes by the line is for `pace.test.ts`.
vi.mock('../src/session/pace', () => ({
  Pace: class {
    size = 8 * 1024 * 1024;
    took(): void {}
  },
}));

const { start } = useServers();
/** `fetch` as it is before a test stands in for it: how the tests reach the server themselves. */
const realFetch = globalThis.fetch;
const MIME = 'video/mp4';
/** How much of a file the uploader sends with one request. */
const STEP = 8 * 1024 * 1024;
/** No upload in this file takes anywhere near as many requests. One that does is going in circles. */
const MAX_REQUESTS = 40;

let api: Api;
let dataDir: string;
beforeAll(async () => {
  // Every test has a project of its own.
  ({ api, dataDir } = await start({ createsPerHour: 1000 }));
});

const stores: MediaStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * `size` bytes that say where they belong: every four of them hold their own place in the file.
 * Bytes that are stored twice, left out or put in the wrong place show in what is served.
 */
function pattern(size: number, salt = 0): Buffer<ArrayBuffer> {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i + 4 <= size; i += 4) bytes.writeUInt32LE((i + salt) >>> 0, i);
  return bytes;
}

/** A request of the uploader as it went out. */
interface Sent {
  method: string;
  /** `Upload-Offset`, and how many bytes the body has: both 0 for the question. */
  offset: number;
  bytes: number;
  /** What the request calls its body (`Content-Type`). */
  type: string | null;
}

/** What stands between the uploader and the server: it answers itself or lets the request through. */
type Respond = (sent: Sent, forward: () => Promise<Response>) => Response | Promise<Response>;

interface Rig {
  store: MediaStore;
  /**
   * The uploader's requests with their answers, and `uploaded` where the store reported the asset
   * as uploaded, in the order in which it all happened.
   */
  log: string[];
  /** What the person was shown of the upload's progress, change by change. */
  progress: (number | null)[];
  /** Upload the asset, as `video/mp4` unless another kind is given. */
  upload(mime?: string): Promise<TransferResult>;
  status(): MediaStatus;
}

const said = (res: Response): string => {
  const offset = res.headers.get('upload-offset');
  const complete = res.headers.get('upload-complete');
  return `${res.status}${offset === null ? '' : ` offset ${offset}`}${complete === null ? '' : ` complete ${complete}`}`;
};

/**
 * A store that holds `file` as the local copy of `assetId`, on the device or (`inMemory`) only in
 * the page that imported it, and whose requests go to the server by way of `respond`.
 */
async function rig(
  project: Project,
  assetId: string,
  file: Buffer<ArrayBuffer>,
  respond: Respond = (_sent, forward) => forward(),
  inMemory = false,
): Promise<Rig> {
  const log: string[] = [];
  let asked = 0;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = String(input);
    // The tests' own requests name the server. The uploader's name a path on the page's origin.
    if (url.startsWith(api.base)) return realFetch(input, init);
    const { pathname, search } = new URL(url, api.base);
    const headers = new Headers(init.headers);
    const method = init.method ?? 'GET';
    const sent: Sent = {
      method,
      offset: Number(headers.get('Upload-Offset') ?? 0),
      bytes: init.body instanceof Blob ? init.body.size : 0,
      type: headers.get('Content-Type'),
    };
    const line = `${method}${method === 'PUT' ? ` ${sent.offset}+${sent.bytes}` : ''} -> `;
    try {
      if (++asked > MAX_REQUESTS) throw new Error('the uploader does not stop asking');
      const res = await respond(sent, () => realFetch(api.base + pathname + search, init));
      log.push(line + said(res));
      return res;
    } catch (err) {
      log.push(line + (err as Error).name);
      throw err;
    }
  });

  const local = new File([file], assetId);
  const dir = {
    getFileHandle: async (name: string) => {
      if (name !== assetId) throw new DOMException(`${name} is not stored`, 'NotFoundError');
      return { getFile: async () => local };
    },
  };
  const app = { getDirectoryHandle: async () => dir };
  const root = { getDirectoryHandle: async () => app };
  const getDirectory = async (): Promise<unknown> => {
    if (inMemory) throw new DOMException('this page may not store anything', 'SecurityError');
    return root;
  };
  vi.stubGlobal('navigator', { storage: { getDirectory } });

  const store = new MediaStore(project.id);
  stores.push(store);
  store.setRemote({ projectId: project.id, token: project.token, canWrite: true });
  // The store says which asset it is, and by that the project flags it.
  store.onUploaded = (id) => log.push(id === assetId ? 'uploaded' : `uploaded ${id}`);
  // The copy to the device fails at once, and the file stays with the page.
  if (inMemory) expect(await store.import(assetId, local)).toBe('failed');
  const progress: (number | null)[] = [];
  let shown: number | null = null;
  store.subscribe(() => {
    const now = store.get(assetId).uploading;
    if (now !== shown) progress.push((shown = now));
  });
  return {
    store,
    log,
    progress,
    upload: (mime = MIME) => store.upload(assetId, mime),
    status: () => store.get(assetId),
  };
}

const mediaPath = (project: Project, assetId: string): string =>
  `/api/projects/${project.id}/media/${assetId}`;
const mediaDir = (project: Project): string => join(dataDir, 'projects', project.id, 'media');

/** A request that adds to an upload past the uploader: another tab's, or an earlier session's. */
async function put(
  project: Project,
  assetId: string,
  offset: number,
  body: Buffer<ArrayBuffer>,
  total: number,
): Promise<Response> {
  const res = await realFetch(api.base + mediaPath(project, assetId), {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${project.token}`,
      'Upload-Offset': String(offset),
      'Upload-Length': String(total),
      'Content-Type': MIME,
    },
    body,
  });
  await res.arrayBuffer();
  return res;
}

/** What the server holds of an asset and what it serves of it, asked as any client asks. */
async function onServer(
  project: Project,
  assetId: string,
): Promise<{ stored: number; complete: boolean; get: number; type: string | null; body: Buffer }> {
  const headers = { Authorization: `Bearer ${project.token}` };
  const path = api.base + mediaPath(project, assetId);
  const probe = await realFetch(`${path}?probe`, { method: 'HEAD', headers });
  expect(probe.status).toBe(200);
  const get = await realFetch(path, { headers });
  return {
    stored: Number(probe.headers.get('upload-offset')),
    complete: probe.headers.get('upload-complete') === '1',
    get: get.status,
    type: get.headers.get('content-type'),
    body: Buffer.from(await get.arrayBuffer()),
  };
}

/** The server has the whole file and gives it to whoever asks, byte for byte. */
async function expectServed(project: Project, assetId: string, file: Buffer): Promise<void> {
  const server = await onServer(project, assetId);
  expect([server.stored, server.complete, server.get]).toEqual([file.length, true, 200]);
  expect(server.type).toBe(MIME);
  expect(server.body.length).toBe(file.length);
  // Where the first wrong byte is says more than that two long buffers differ.
  const wrongAt = server.body.equals(file) ? -1 : server.body.findIndex((byte, i) => byte !== file[i]);
  expect(wrongAt).toBe(-1);
}

/** The server holds `stored` bytes of an upload it has not completed, and serves nothing of it. */
async function expectNotServed(project: Project, assetId: string, stored: number): Promise<void> {
  const server = await onServer(project, assetId);
  expect([server.stored, server.complete, server.get]).toEqual([stored, false, 404]);
}

/**
 * Make the write that completes an upload fail, as it does on a full disk: a directory stands
 * where the server writes the asset's description. `unblock` takes the obstacle away again, and
 * `failures` tells why the server failed at each request it has since logged as failed.
 */
async function blockCompletion(
  project: Project,
  assetId: string,
): Promise<{ unblock(): Promise<void>; failures(): unknown[] }> {
  const obstacle = join(mediaDir(project), `${assetId}.json.tmp`);
  await mkdir(obstacle, { recursive: true });
  const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  return {
    unblock: () => rm(obstacle, { recursive: true }),
    failures: () => logged.mock.calls.map(([, err]) => (err as NodeJS.ErrnoException | undefined)?.code),
  };
}

describe('uploading to the server', () => {
  it('sends a file larger than one request in order, and shows how far it has got', async () => {
    const project = await api.createProject();
    // Two full requests and a short one.
    const bytes = pattern(2 * STEP + 4321);
    const up = await rig(project, 'asset_large', bytes);

    expect(await up.upload()).toBe('done');
    expect(up.log).toEqual([
      'HEAD -> 200 offset 0 complete 0',
      `PUT 0+${STEP} -> 204 offset ${STEP} complete 0`,
      `PUT ${STEP}+${STEP} -> 204 offset ${2 * STEP} complete 0`,
      `PUT ${2 * STEP}+4321 -> 204 offset ${bytes.length} complete 1`,
      'uploaded',
    ]);
    // Never backwards, and at the end before it is taken away.
    expect(up.progress).toEqual([0, STEP / bytes.length, (2 * STEP) / bytes.length, 1, null]);
    expect(up.status().transferError).toBeNull();
    await expectServed(project, 'asset_large', bytes);
  });

  it('stores an empty file with one request that carries nothing', async () => {
    const project = await api.createProject();
    // A stored file that is empty reads as no file, so this one is held by the page that imported it.
    const up = await rig(project, 'asset_empty', pattern(0), undefined, true);

    expect(await up.upload()).toBe('done');
    expect(up.log).toEqual([
      'HEAD -> 200 offset 0 complete 0',
      'PUT 0+0 -> 204 offset 0 complete 1',
      'uploaded',
    ]);
    expect(up.progress).toEqual([0, 1, null]);
    const server = await onServer(project, 'asset_empty');
    expect([server.stored, server.complete, server.get, server.body.length]).toEqual([0, true, 200, 0]);
  });

  it('asks and sends nothing more for an asset the server already has complete', async () => {
    const project = await api.createProject();
    const bytes = pattern(70_000);
    expect((await put(project, 'asset_there', 0, bytes, bytes.length)).headers.get('upload-complete')).toBe(
      '1',
    );
    const up = await rig(project, 'asset_there', bytes);

    expect(await up.upload()).toBe('done');
    expect(up.log).toEqual(['HEAD -> 200 offset 70000 complete 1', 'uploaded']);
    expect(up.status()).toMatchObject({ uploading: null, transferError: null });
    // An upload that has ended is not in the way of the next: asked again, it asks again.
    up.log.length = 0;
    expect(await up.upload()).toBe('done');
    expect(up.log).toEqual(['HEAD -> 200 offset 70000 complete 1', 'uploaded']);
    await expectServed(project, 'asset_there', bytes);
  });

  it('takes the word of a request that finds the asset complete', async () => {
    const project = await api.createProject();
    const bytes = pattern(70_000);
    let other: string | null = null;
    const up = await rig(project, 'asset_beaten', bytes, async (sent, forward) => {
      if (sent.method === 'PUT' && other === null) {
        // The person's other tab finishes the same upload between the question and the request.
        other = (await put(project, 'asset_beaten', 0, bytes, bytes.length)).headers.get('upload-complete');
      }
      return forward();
    });

    expect(await up.upload()).toBe('done');
    expect(other).toBe('1');
    expect(up.log).toEqual([
      'HEAD -> 200 offset 0 complete 0',
      'PUT 0+70000 -> 204 offset 70000 complete 1',
      'uploaded',
    ]);
    await expectServed(project, 'asset_beaten', bytes);
  });

  it.each([100_000, 2 * STEP + 4321])(
    'completes an asset of which the server holds every byte and which it never completed (%i bytes)',
    async (size) => {
      const project = await api.createProject();
      const bytes = pattern(size);
      const { unblock, failures } = await blockCompletion(project, 'asset_stuck');
      const up = await rig(project, 'asset_stuck', bytes);
      // The requests that go before the one with the last byte: none for the smaller file.
      const full: string[] = [];
      for (let at = 0; at + STEP < size; at += STEP)
        full.push(`PUT ${at}+${STEP} -> 204 offset ${at + STEP} complete 0`);
      const rest = size - full.length * STEP;

      // The last byte arrives and the server fails to make the asset of what it has.
      expect(await up.upload()).toBe('retry');
      expect(up.log).toEqual([
        'HEAD -> 200 offset 0 complete 0',
        ...full,
        `PUT ${size - rest}+${rest} -> 500`,
      ]);
      expect(up.status()).toMatchObject({ uploading: null, transferError: NOT_NOW });
      await expectNotServed(project, 'asset_stuck', size);

      // Nothing is left to send, and the asset is still not uploaded: the server has to be asked to
      // complete it, and as long as it cannot, nobody is told that the file is there.
      up.log.length = 0;
      expect(await up.upload()).toBe('retry');
      expect(up.log).toEqual([`HEAD -> 200 offset ${size} complete 0`, `PUT ${size}+0 -> 500`]);
      expect(up.status()).toMatchObject({ uploading: null, transferError: NOT_NOW });
      await expectNotServed(project, 'asset_stuck', size);
      expect(failures()).toEqual(['EISDIR', 'EISDIR']);

      await unblock();
      up.log.length = 0;
      expect(await up.upload()).toBe('done');
      expect(up.log).toEqual([
        `HEAD -> 200 offset ${size} complete 0`,
        `PUT ${size}+0 -> 204 offset ${size} complete 1`,
        'uploaded',
      ]);
      expect(up.status()).toMatchObject({ uploading: null, transferError: null });
      await expectServed(project, 'asset_stuck', bytes);
    },
  );

  it('completes an asset of which a refusal says that every byte is stored', async () => {
    const project = await api.createProject();
    const bytes = pattern(100_000);
    const { unblock, failures } = await blockCompletion(project, 'asset_raced');
    let other: number | null = null;
    const up = await rig(project, 'asset_raced', bytes, async (sent, forward) => {
      if (sent.method === 'PUT' && other === null) {
        // Between the uploader's question and its first request the same file arrives whole from
        // elsewhere (the person's other tab), and the server fails to complete it.
        other = (await put(project, 'asset_raced', 0, bytes, bytes.length)).status;
        await unblock();
      }
      return forward();
    });

    expect(await up.upload()).toBe('done');
    expect([other, failures()]).toEqual([500, ['EISDIR']]);
    expect(up.log).toEqual([
      'HEAD -> 200 offset 0 complete 0',
      'PUT 0+100000 -> 409 offset 100000 complete 0',
      'PUT 100000+0 -> 204 offset 100000 complete 1',
      'uploaded',
    ]);
    await expectServed(project, 'asset_raced', bytes);
  });

  it('leaves alone a part on the server that is longer than the file', async () => {
    const project = await api.createProject();
    const bytes = pattern(50_000);
    // An unfinished upload of something longer stands under the asset's id.
    const longer = pattern(80_000, 7).subarray(0, 60_000);
    expect((await put(project, 'asset_longer', 0, longer, 80_000)).status).toBe(204);
    const part = join(mediaDir(project), 'asset_longer.part');
    const before = await stat(part);
    const up = await rig(project, 'asset_longer', bytes);

    // Tried twice, as the queue does: each time one question and nothing else.
    for (const asked of [1, 2]) {
      expect(await up.upload()).toBe('retry');
      expect(up.log).toEqual(Array(asked).fill('HEAD -> 200 offset 60000 complete 0'));
      expect(up.status()).toMatchObject({
        uploading: null,
        transferError: 'Upload failed (the server holds a longer file)',
      });
    }
    await expectNotServed(project, 'asset_longer', 60_000);
    expect((await readFile(part)).equals(longer)).toBe(true);
    // Not written to either, so the server still clears it away as a part nobody came back to.
    expect((await stat(part)).mtimeMs).toBe(before.mtimeMs);
  });

  it('follows a refusal that names more than was asked for, and sends only what is missing', async () => {
    const project = await api.createProject();
    const bytes = pattern(300_000);
    // An earlier session got this far.
    expect((await put(project, 'asset_ahead', 0, bytes.subarray(0, 120_000), bytes.length)).status).toBe(204);
    let other: number | null = null;
    const up = await rig(project, 'asset_ahead', bytes, async (sent, forward) => {
      if (sent.method === 'PUT' && other === null) {
        // Another tab adds to the upload between the uploader's question and its request.
        other = (await put(project, 'asset_ahead', 120_000, bytes.subarray(120_000, 121_000), bytes.length))
          .status;
      }
      return forward();
    });

    expect(await up.upload()).toBe('done');
    expect(other).toBe(204);
    expect(up.log).toEqual([
      'HEAD -> 200 offset 120000 complete 0',
      'PUT 120000+180000 -> 409 offset 121000 complete 0',
      'PUT 121000+179000 -> 204 offset 300000 complete 1',
      'uploaded',
    ]);
    await expectServed(project, 'asset_ahead', bytes);
  });

  it('follows a refusal that names less than was asked for, and sends those bytes again', async () => {
    const project = await api.createProject();
    const bytes = pattern(300_000);
    expect((await put(project, 'asset_behind', 0, bytes.subarray(0, 120_000), bytes.length)).status).toBe(
      204,
    );
    let cleared: number | null = null;
    const up = await rig(project, 'asset_behind', bytes, async (sent, forward) => {
      if (sent.method === 'PUT' && cleared === null) {
        // What was stored goes away between the uploader's question and its request.
        const gone = await realFetch(api.base + mediaPath(project, 'asset_behind'), {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${project.token}` },
        });
        cleared = gone.status;
      }
      return forward();
    });

    expect(await up.upload()).toBe('done');
    expect(cleared).toBe(204);
    expect(up.log).toEqual([
      'HEAD -> 200 offset 120000 complete 0',
      'PUT 120000+180000 -> 409 offset 0 complete 0',
      'PUT 0+300000 -> 204 offset 300000 complete 1',
      'uploaded',
    ]);
    // Back to the start, because that is where the server is.
    expect(up.progress).toEqual([0, 0.4, 0, 1, null]);
    await expectServed(project, 'asset_behind', bytes);
  });

  it('starts at the beginning when its question is not answered, and is told where to go on', async () => {
    const project = await api.createProject();
    const bytes = pattern(300_000);
    expect((await put(project, 'asset_unasked', 0, bytes.subarray(0, 120_000), bytes.length)).status).toBe(
      204,
    );
    const up = await rig(project, 'asset_unasked', bytes, (sent, forward) =>
      sent.method === 'HEAD' ? new Response(null, { status: 503 }) : forward(),
    );

    expect(await up.upload()).toBe('done');
    expect(up.log).toEqual([
      'HEAD -> 503',
      'PUT 0+300000 -> 409 offset 120000 complete 0',
      'PUT 120000+180000 -> 204 offset 300000 complete 1',
      'uploaded',
    ]);
    await expectServed(project, 'asset_unasked', bytes);
  });

  it('goes on from what the server holds after a request was cut off in the middle', async () => {
    const project = await api.createProject();
    const bytes = pattern(300_000);
    let cut = false;
    const up = await rig(project, 'asset_cut', bytes, async (sent, forward) => {
      if (sent.method !== 'PUT' || cut) return forward();
      cut = true;
      // The connection dies with part of the body delivered. The server keeps what reached it,
      // which a request of just those bytes stands in for here, and the uploader hears nothing.
      await put(project, 'asset_cut', sent.offset, bytes.subarray(0, 123_457), bytes.length);
      throw new TypeError('fetch failed');
    });

    expect(await up.upload()).toBe('retry');
    expect(up.log).toEqual(['HEAD -> 200 offset 0 complete 0', 'PUT 0+300000 -> TypeError']);
    expect(up.status()).toMatchObject({ uploading: null, transferError: 'Upload interrupted' });
    await expectNotServed(project, 'asset_cut', 123_457);

    up.log.length = 0;
    expect(await up.upload()).toBe('done');
    expect(up.log).toEqual([
      'HEAD -> 200 offset 123457 complete 0',
      'PUT 123457+176543 -> 204 offset 300000 complete 1',
      'uploaded',
    ]);
    expect(up.status()).toMatchObject({ uploading: null, transferError: null });
    await expectServed(project, 'asset_cut', bytes);
  });

  it('gives up for now when it is refused over and over', async () => {
    const project = await api.createProject();
    const bytes = pattern(300_000);
    let at = 0;
    const up = await rig(project, 'asset_contested', bytes, async (sent, forward) => {
      if (sent.method === 'PUT') {
        // Every request of the uploader finds a thousand bytes more than it was told of.
        await put(project, 'asset_contested', at, bytes.subarray(at, at + 1000), bytes.length);
        at += 1000;
      }
      return forward();
    });

    expect(await up.upload()).toBe('retry');
    expect(up.log).toEqual([
      'HEAD -> 200 offset 0 complete 0',
      'PUT 0+300000 -> 409 offset 1000 complete 0',
      'PUT 1000+299000 -> 409 offset 2000 complete 0',
      'PUT 2000+298000 -> 409 offset 3000 complete 0',
      'PUT 3000+297000 -> 409 offset 4000 complete 0',
      'PUT 4000+296000 -> 409 offset 5000 complete 0',
      'PUT 5000+295000 -> 409 offset 6000 complete 0',
    ]);
    expect(up.status()).toMatchObject({ uploading: null, transferError: 'Upload kept desynchronising' });
    await expectNotServed(project, 'asset_contested', 6000);
  });

  it('runs once for an asset, however often it is asked to', async () => {
    const project = await api.createProject();
    const bytes = pattern(50_000);
    let second: TransferResult | null = null;
    const up = await rig(project, 'asset_twice', bytes, async (sent, forward) => {
      if (sent.method === 'PUT') second = await up.upload();
      return forward();
    });

    expect(await up.upload()).toBe('done');
    expect(second).toBe('retry');
    expect(up.log).toEqual([
      'HEAD -> 200 offset 0 complete 0',
      'PUT 0+50000 -> 204 offset 50000 complete 1',
      'uploaded',
    ]);
    await expectServed(project, 'asset_twice', bytes);
  });

  it.each([
    ['cancelTransfers', 'HEAD'],
    ['cancelTransfers', 'PUT'],
    ['destroy', 'HEAD'],
    ['destroy', 'PUT'],
  ] as const)('stops without a word when %s cuts its %s short', async (stop, at) => {
    const project = await api.createProject();
    const bytes = pattern(50_000);
    let stopped = false;
    const up = await rig(project, 'asset_stopped', bytes, (sent, forward) => {
      if (sent.method === at && !stopped) {
        stopped = true;
        up.store[stop]();
      }
      return forward();
    });

    expect(await up.upload()).toBe('retry');
    expect(up.log).toEqual(
      at === 'HEAD'
        ? ['HEAD -> AbortError']
        : ['HEAD -> 200 offset 0 complete 0', 'PUT 0+50000 -> AbortError'],
    );
    expect(up.status()).toMatchObject({ uploading: null, transferError: null });
    await expectNotServed(project, 'asset_stopped', 0);

    // An upload that was stopped is not in the way of the next: asked for again, it runs as a new
    // one. A store that was destroyed does nothing more.
    up.log.length = 0;
    if (stop === 'destroy') {
      expect(await up.upload()).toBe('retry');
      expect(up.log).toEqual([]);
    } else {
      expect(await up.upload()).toBe('done');
      expect(up.log).toEqual([
        'HEAD -> 200 offset 0 complete 0',
        'PUT 0+50000 -> 204 offset 50000 complete 1',
        'uploaded',
      ]);
      await expectServed(project, 'asset_stopped', bytes);
    }
  });

  it('does not begin without a server to write to or a file to send', async () => {
    const project = await api.createProject();
    const up = await rig(project, 'asset_idle', pattern(1000));

    up.store.setRemote({ projectId: project.id, token: project.token, canWrite: false });
    expect(await up.upload()).toBe('retry');
    up.store.setRemote(null);
    expect(await up.upload()).toBe('retry');
    up.store.setRemote({ projectId: project.id, token: project.token, canWrite: true });
    expect(await up.store.upload('asset_elsewhere', MIME)).toBe('retry');
    up.store.destroy();
    expect(await up.upload()).toBe('retry');
    expect(up.log).toEqual([]);
    expect(up.status().transferError).toBeNull();
  });
});

/**
 * Answers the server does not give, from whatever else may answer in its place or from a server
 * that is not right. No real server is asked from here on: the answers are made up one by one.
 */
const answer = (status: number, offset?: string | number, complete?: string): Response =>
  new Response(null, {
    status,
    headers: {
      ...(offset === undefined ? null : { 'Upload-Offset': String(offset) }),
      ...(complete === undefined ? null : { 'Upload-Complete': complete }),
    },
  });
const nothingStored = (): Response => answer(200, 0, '0');
const ASKED = 'HEAD -> 200 offset 0 complete 0';
/** Said of whatever the server could not do at the moment. */
const NOT_NOW = 'The server could not take this file just now. It is tried again by itself';
const NOT_UNDERSTOOD = 'Upload failed (answer not understood)';
const LONGER = 'Upload failed (the server holds a longer file)';
const NO_PROGRESS = 'Upload made no progress';
const REFUSED_TOO_OFTEN = 'Upload kept desynchronising';

let scriptedUploads = 0;
/**
 * An upload of `size` bytes whose question is answered by `held` and every request by `taken`.
 * What the file holds is of no account, since nobody stores it. A file without bytes is held by
 * the page, as in the test with the real server, and such a file outlives the store it was given
 * to: so every upload has a project of its own here too.
 */
const scripted = (size: number, held: () => Response, taken: (sent: Sent) => Response): Promise<Rig> =>
  rig(
    { id: `scripted_${++scriptedUploads}`, token: 'unused' },
    'asset_scripted',
    Buffer.alloc(size),
    (sent) => (sent.method === 'HEAD' ? held() : taken(sent)),
    size === 0,
  );

/**
 * What an answer says is read the same way for a file without bytes, for one that fits into a
 * request and for one that takes three of them.
 */
const SIZES = [0, 1000, 2 * STEP + 4321];
/** Each case with its name in front, for a title that shows the name whole: `$name` cuts it short. */
const named = <T extends { name: string }>(cases: T[]): [string, T][] => cases.map((c) => [c.name, c]);

describe.each(SIZES)('uploading a file of %i bytes, and what the answers say', (SIZE) => {
  /** A request that starts at `from`, as the log shows it: it carries what is left, or a full step. */
  const request = (from: number): string => `PUT ${from}+${Math.min(SIZE - from, STEP)}`;
  /**
   * A place with bytes of the file before it and after it: where the first of several requests
   * ends, or 400 of the 1000. A file without bytes has none.
   */
  const MID = SIZE > STEP ? STEP : SIZE * 0.4;

  /** The answers of one upload. What a request is answered depends on nothing but the request. */
  interface Answers {
    name: string;
    /** The answer to the question: that nothing is stored, unless another is given. */
    held?: () => Response;
    taken?: (sent: Sent) => Response;
    log: string[];
  }

  const notDone: (Answers & { error: string })[] = [
    {
      name: 'a request taken without a word about what is stored',
      taken: () => answer(204),
      log: [ASKED, `${request(0)} -> 204`],
      error: NOT_UNDERSTOOD,
    },
    {
      name: 'a request taken that leaves the server where it was',
      taken: (sent) => answer(204, sent.offset, '0'),
      log: [ASKED, `${request(0)} -> 204 offset 0 complete 0`],
      error: NO_PROGRESS,
    },
    {
      name: 'a request taken that names more bytes than the file has',
      taken: () => answer(204, SIZE + 1, '0'),
      log: [ASKED, `${request(0)} -> 204 offset ${SIZE + 1} complete 0`],
      error: LONGER,
    },
    {
      name: 'a refusal that names more bytes than the file has',
      taken: () => answer(409, SIZE + 1, '0'),
      log: [ASKED, `${request(0)} -> 409 offset ${SIZE + 1} complete 0`],
      error: LONGER,
    },
    {
      name: 'a refusal that names no place to go on from',
      taken: () => answer(409),
      log: [ASKED, `${request(0)} -> 409`],
      error: NOT_UNDERSTOOD,
    },
    {
      name: 'one refusal after the other that names the place the request started from',
      taken: (sent) => answer(409, sent.offset, '0'),
      log: [ASKED, ...Array<string>(6).fill(`${request(0)} -> 409 offset 0 complete 0`)],
      error: REFUSED_TOO_OFTEN,
    },
    {
      name: 'a refusal that calls the asset complete',
      taken: () => answer(409, SIZE, '1'),
      log: [
        ASKED,
        `${request(0)} -> 409 offset ${SIZE} complete 1`,
        ...Array<string>(5).fill(`PUT ${SIZE}+0 -> 409 offset ${SIZE} complete 1`),
      ],
      error: REFUSED_TOO_OFTEN,
    },
    // The server writes 1 for an asset that is complete, and nothing else is read as that.
    ...['yes', 'true', '01'].map((word) => ({
      name: `answers that say "${word}" where the server says 1`,
      held: () => answer(200, SIZE, word),
      taken: () => answer(204, SIZE, word),
      log: [
        `HEAD -> 200 offset ${SIZE} complete ${word}`,
        `PUT ${SIZE}+0 -> 204 offset ${SIZE} complete ${word}`,
      ],
      error: NO_PROGRESS,
    })),
  ];
  /** The same for answers that name a place inside the file. */
  const notDoneInside: (Answers & { error: string })[] = [
    {
      name: 'a request taken that leaves the server with less than it had',
      held: () => answer(200, MID, '0'),
      taken: () => answer(204, MID - 100, '0'),
      log: [`HEAD -> 200 offset ${MID} complete 0`, `${request(MID)} -> 204 offset ${MID - 100} complete 0`],
      error: NO_PROGRESS,
    },
    {
      name: 'the request that should complete the asset taken, and the asset not complete',
      held: () => answer(200, SIZE, '0'),
      taken: () => answer(204, SIZE, '0'),
      log: [`HEAD -> 200 offset ${SIZE} complete 0`, `PUT ${SIZE}+0 -> 204 offset ${SIZE} complete 0`],
      error: NO_PROGRESS,
    },
    {
      name: 'a later request taken that leaves the server where it was',
      taken: () => answer(204, MID, '0'),
      log: [
        ASKED,
        `${request(0)} -> 204 offset ${MID} complete 0`,
        `${request(MID)} -> 204 offset ${MID} complete 0`,
      ],
      error: NO_PROGRESS,
    },
    {
      name: 'a request taken after a refusal that leaves the server where it was',
      taken: (sent) => answer(sent.offset === 0 ? 409 : 204, MID, '0'),
      log: [
        ASKED,
        `${request(0)} -> 409 offset ${MID} complete 0`,
        `${request(MID)} -> 204 offset ${MID} complete 0`,
      ],
      error: NO_PROGRESS,
    },
    {
      // Taken from the beginning and sent back there from the middle: every refusal counts,
      // however many requests were taken in between.
      name: 'requests taken and refusals in turn, over and over',
      taken: (sent) => (sent.offset === 0 ? answer(204, MID, '0') : answer(409, 0, '0')),
      log: [
        ASKED,
        ...Array<string[]>(6)
          .fill([
            `${request(0)} -> 204 offset ${MID} complete 0`,
            `${request(MID)} -> 409 offset 0 complete 0`,
          ])
          .flat(),
      ],
      error: REFUSED_TOO_OFTEN,
    },
  ];

  it.each(named(SIZE === 0 ? notDone : [...notDone, ...notDoneInside]))(
    'is not done after %s',
    async (_name, { held = nothingStored, taken = () => answer(500), log, error }) => {
      const up = await scripted(SIZE, held, taken);

      expect(await up.upload()).toBe('retry');
      expect(up.log).toEqual(log);
      expect(up.status()).toMatchObject({ uploading: null, transferError: error });
      for (const share of up.progress) if (share !== null) expect(share >= 0 && share <= 1).toBe(true);
    },
  );

  // The word that the asset is complete ends an upload by itself, whatever it says of the bytes:
  // fewer than the file has, more, none or no number. Nothing the uploader could send changes an
  // asset that is complete, and nothing but a deletion takes it away, so calling it an error would
  // leave an error that every later attempt meets again.
  const done: Answers[] = [
    {
      name: 'its question is answered "complete" without a word about the bytes',
      held: () => answer(200, undefined, '1'),
      log: ['HEAD -> 200 complete 1', 'uploaded'],
    },
    {
      name: 'a request is answered "complete" without a word about the bytes',
      taken: () => answer(204, undefined, '1'),
      log: [ASKED, `${request(0)} -> 204 complete 1`, 'uploaded'],
    },
    {
      name: 'its question is answered "complete" with more bytes than the file has',
      held: () => answer(200, SIZE + 1, '1'),
      log: [`HEAD -> 200 offset ${SIZE + 1} complete 1`, 'uploaded'],
    },
    {
      name: 'a request is answered "complete" with more bytes than the file has',
      taken: () => answer(204, SIZE + 1, '1'),
      log: [ASKED, `${request(0)} -> 204 offset ${SIZE + 1} complete 1`, 'uploaded'],
    },
    {
      name: 'its question is answered "complete" with bytes that are no number',
      held: () => answer(200, 'lots', '1'),
      log: ['HEAD -> 200 offset lots complete 1', 'uploaded'],
    },
    {
      name: 'a request is answered "complete" with bytes that are no number',
      taken: () => answer(204, 'lots', '1'),
      log: [ASKED, `${request(0)} -> 204 offset lots complete 1`, 'uploaded'],
    },
  ];
  const doneInside: Answers[] = [
    {
      name: 'its question is answered "complete" with fewer bytes than the file has',
      held: () => answer(200, MID, '1'),
      log: [`HEAD -> 200 offset ${MID} complete 1`, 'uploaded'],
    },
    {
      name: 'a request is answered "complete" with fewer bytes than the file has',
      taken: () => answer(204, MID, '1'),
      log: [ASKED, `${request(0)} -> 204 offset ${MID} complete 1`, 'uploaded'],
    },
  ];

  it.each(named(SIZE === 0 ? done : [...done, ...doneInside]))(
    'is done when %s',
    async (_name, { held = nothingStored, taken = () => answer(500), log }) => {
      const up = await scripted(SIZE, held, taken);

      expect(await up.upload()).toBe('done');
      expect(up.log).toEqual(log);
      expect(up.status()).toMatchObject({ uploading: null, transferError: null });
      expect(up.progress).toEqual([0, 1, null]);
    },
  );

  it.each([
    ['lots', NOT_UNDERSTOOD],
    ['-1', NOT_UNDERSTOOD],
    ['1.5', NOT_UNDERSTOOD],
    ['1e2', NOT_UNDERSTOOD],
    ['0x10', NOT_UNDERSTOOD],
    ['12 34', NOT_UNDERSTOOD],
    ['', NOT_UNDERSTOOD],
    ['99999999999999999999', NOT_UNDERSTOOD],
    // One digit more than the server itself takes for a number of bytes.
    ['1000000000000000', NOT_UNDERSTOOD],
    [String(SIZE + 1), LONGER],
  ])('sends nothing when its question is answered with "%s" bytes stored', async (stored, error) => {
    // Whatever it sent would be taken: only the answer to its question stands in the way.
    const up = await scripted(
      SIZE,
      () => answer(200, stored, '0'),
      () => answer(204, SIZE, '1'),
    );

    expect(await up.upload()).toBe('retry');
    expect(up.log).toEqual([`HEAD -> 200 offset ${stored} complete 0`]);
    expect(up.status()).toMatchObject({ uploading: null, transferError: error });
  });

  it('sends nothing when the answer to its question says nothing', async () => {
    const up = await scripted(
      SIZE,
      () => answer(200),
      () => answer(204, SIZE, '1'),
    );

    expect(await up.upload()).toBe('retry');
    expect(up.log).toEqual(['HEAD -> 200']);
    expect(up.status()).toMatchObject({ uploading: null, transferError: NOT_UNDERSTOOD });
  });
});

describe('uploading, and what an attempt leaves behind', () => {
  const SIZE = 1000;
  const TAKEN_WHOLE = 'PUT 0+1000 -> 204 offset 1000 complete 1';

  it.each([
    [403, 'failed', 'The server does not take files with the link you have. Ask for one that lets you edit'],
    [
      413,
      'failed',
      'This file is larger than the server takes, so nobody else has it. Convert it to a smaller one and add that',
    ],
    [416, 'failed', 'The server did not take this file, so nobody else has it'],
    [408, 'retry', NOT_NOW],
    [429, 'retry', NOT_NOW],
    [503, 'retry', NOT_NOW],
  ] as const)(
    'ends as the answer %i calls for (%s), and runs anew the next time',
    async (status, result, said) => {
      let refusing = true;
      const up = await scripted(SIZE, nothingStored, () =>
        refusing ? answer(status) : answer(204, SIZE, '1'),
      );

      expect(await up.upload()).toBe(result);
      expect(up.log).toEqual([ASKED, `PUT 0+1000 -> ${status}`]);
      expect(up.status()).toMatchObject({ uploading: null, transferError: said });

      // The queue tries again by itself, or the person asks for it: either way a new upload.
      refusing = false;
      up.log.length = 0;
      expect(await up.upload()).toBe('done');
      expect(up.log).toEqual([ASKED, TAKEN_WHOLE, 'uploaded']);
      expect(up.status()).toMatchObject({ uploading: null, transferError: null });
    },
  );

  it('has words for whatever a server can answer, for a file that goes there and for one that is to come', () => {
    for (const place of ['the server', 'the computer this project is on'])
      for (const say of [whyNotTaken, whyNotSent])
        for (const status of [400, 401, 403, 404, 408, 410, 413, 416, 429, 500, 502, 503, 507, 530]) {
          const words = say(status, place);
          expect(words).toMatch(/^[A-Z][^0-9]+[^.]$/);
          expect(words.toLowerCase()).toContain(place);
        }
  });

  it('goes on trying while the disk of the server is full, and says that it is', async () => {
    const up = await scripted(SIZE, nothingStored, () => answer(507));
    expect(await up.upload()).toBe('retry');
    expect(up.status().transferError).toBe('There is no room left on the server');
  });

  it('shows nothing of an earlier failure from the moment it is tried again', async () => {
    /** What the person is shown of the last failure at the moment the uploader asks its question. */
    const shown: (string | null)[] = [];
    let complete = false;
    const up = await scripted(
      SIZE,
      () => {
        shown.push(up.status().transferError);
        return complete ? answer(200, SIZE, '1') : nothingStored();
      },
      () => answer(503),
    );

    expect(await up.upload()).toBe('retry');
    expect(up.status().transferError).toBe(NOT_NOW);

    // The file has got there by another way since, and the question alone ends the next attempt.
    complete = true;
    expect(await up.upload()).toBe('done');
    expect(up.log).toEqual([ASKED, 'PUT 0+1000 -> 503', 'HEAD -> 200 offset 1000 complete 1', 'uploaded']);
    expect(shown).toEqual([null, null]);
    expect(up.status()).toMatchObject({ uploading: null, transferError: null });
  });

  it('calls a file of no known kind plain bytes', async () => {
    const kinds: (string | null)[] = [];
    const up = await scripted(SIZE, nothingStored, (sent) => {
      kinds.push(sent.type);
      return answer(204, SIZE, '1');
    });

    expect(await up.upload('')).toBe('done');
    expect(up.log).toEqual([ASKED, TAKEN_WHOLE, 'uploaded']);
    expect(kinds).toEqual(['application/octet-stream']);
  });
});
