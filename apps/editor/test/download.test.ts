/** Files that come from somebody else's server: how they are asked for, and how much is let in. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeNetwork, Identity, json, standInPage, type Answer } from './strangers';

const HERE = 'https://quiet-lake-1234.trycloudflare.com';
const TOKEN = 'eyJwIjoieCJ9.c2VjcmV0';
const right = new Identity();
const FILE = 'the whole file';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function rig(answer: Answer, identity = right) {
  vi.resetModules();
  standInPage('https://editor.example/', true);
  /** What was written to the device, and whether it was kept. */
  const device = { bytes: 0, kept: false, full: false, quota: undefined as number | undefined };
  const file = {
    getFile: async () => new File([], 'a1'),
    createWritable: async () => ({
      write: async (chunk: Uint8Array) => {
        if (device.full) throw new DOMException('full', 'QuotaExceededError');
        device.bytes += chunk.byteLength;
      },
      close: async () => void (device.kept = true),
      abort: async () => {},
    }),
  };
  const dir = { getFileHandle: async () => file, removeEntry: async () => {} };
  const app = { getDirectoryHandle: async () => dir };
  vi.stubGlobal('navigator', {
    storage: {
      getDirectory: async () => ({ getDirectoryHandle: async () => app }),
      estimate: async () => ({ quota: device.quota, usage: device.bytes }),
    },
  });
  const net = new FakeNetwork();
  net.put(HERE, identity, answer);
  const { MediaStore } = await import('../src/session/mediaStore');
  const { serverAt } = await import('../src/session/api');
  const server = serverAt(HERE, right.id);
  const store = new MediaStore('p1');
  store.setRemote({ projectId: 'p1', token: TOKEN, canWrite: false, server });
  return { store, server, device, net };
}

const media =
  (body: () => BodyInit): Answer =>
  ({ what }) =>
    what === 'GET /api/projects/p1/media/a1' ? new Response(body()) : undefined;

describe('a file on somebody else’s server', () => {
  it('is kept when it is as large as the project says, and stopped when it goes on', async () => {
    const whole = await rig(media(() => FILE));
    await whole.store.download('a1', FILE.length);
    expect(whole.device).toMatchObject({ bytes: FILE.length, kept: true });

    const chunk = 64 * 1024;
    // Far more than was said, and not without an end: a test of what is not stopped has to end, too.
    const flooding = (): ReadableStream<Uint8Array> => {
      let sent = 0;
      return new ReadableStream({
        pull: (c) => (++sent > 50 ? c.close() : c.enqueue(new Uint8Array(chunk))),
      });
    };
    const flood = await rig(media(flooding));
    expect(await flood.store.download('a1', 3 * chunk)).toBe('failed');
    expect(flood.device).toMatchObject({ bytes: 3 * chunk, kept: false });
    expect(flood.store.get('a1').transferError).toContain('larger than the project says');
  });

  it('costs contact with it when the connection breaks off, and not when it is this device or that file', async () => {
    const pieces = (last: (c: ReadableStreamDefaultController) => void): (() => BodyInit) => {
      let sent = 0;
      return () => new ReadableStream({ pull: (c) => (++sent > 1 ? last(c) : c.enqueue(new Uint8Array(4))) });
    };
    const full = await rig(media(() => FILE));
    full.device.full = true;
    expect(await full.store.download('a1', FILE.length)).toBe('retry');
    expect(full.server.inContact).toBe(true);

    const sick = await rig(({ what }) =>
      what.startsWith('GET ') ? json({ error: 'internal server error' }, 500) : undefined,
    );
    expect(await sick.store.download('a1', FILE.length)).toBe('retry');
    expect(sick.server.inContact).toBe(true);

    const gone = await rig(media(pieces((c) => c.error(new TypeError('network error')))));
    expect(await gone.store.download('a1', FILE.length)).toBe('retry');
    expect(gone.device.kept).toBe(false);
    expect(gone.server.inContact).toBe(false);
  });

  it('keeps nobody waiting who plays it meanwhile', async () => {
    // Chromium has whoever asks for an address wait, 20 seconds long, while an answer from the same
    // address is on its way into its cache. The player asks for parts of the file at this address.
    const { store, net } = await rig(media(() => FILE));
    expect(await store.download('a1', FILE.length)).toBe('done');
    const [asked] = net.requests.filter(({ what }) => what === 'GET /api/projects/p1/media/a1');
    expect(asked!.init.cache).toBe('no-store');
  });

  it('is not copied into the last of the room there is here, and plays from where it is', async () => {
    const MIB = 1024 ** 2;
    const piece = new Uint8Array(8 * MIB);
    const pieces = (n: number) => (): BodyInit => {
      let sent = 0;
      return new ReadableStream({ pull: (c) => (++sent > n ? c.close() : c.enqueue(piece)) });
    };
    // A tenth of the room is left alone. This file would go into it.
    const said = await rig(media(pieces(12)));
    said.device.quota = 100 * MIB;
    expect(await said.store.download('a1', 96 * MIB)).toBe('failed');
    expect(said.device).toMatchObject({ bytes: 0, kept: false });
    expect(said.store.get('a1').transferError).toContain('No room on this device');
    expect(await said.store.resolver(() => true)('a1')).toMatchObject({ url: expect.any(String) });

    // One whose size nobody has told is stopped on the way.
    const unsaid = await rig(media(pieces(20)));
    unsaid.device.quota = 100 * MIB;
    expect(await unsaid.store.download('a1')).toBe('failed');
    expect(unsaid.device.kept).toBe(false);
    expect(unsaid.device.bytes).toBeLessThan(130 * MIB);

    const fits = await rig(media(pieces(10)));
    fits.device.quota = 100 * MIB;
    expect(await fits.store.download('a1', 80 * MIB)).toBe('done');
    expect(fits.device).toMatchObject({ bytes: 80 * MIB, kept: true });
  });

  it('is asked for as a file, whatever its id says', async () => {
    const { store, net } = await rig(media(() => FILE));
    for (const id of ['../../../../elsewhere', '..', 'a1?t=mine', 'a/b', '%2e%2e'])
      expect(await store.download(id, FILE.length)).not.toBe('done');
    const asked = net.requests.filter(({ what }) => what.startsWith('GET '));
    expect(new Set(asked.map(({ url }) => new URL(url).pathname))).toEqual(
      new Set(['/api/projects/p1/media/-']),
    );
  });

  it('is not asked for at the address of the server when another one is there', async () => {
    const { store, server, net } = await rig(
      media(() => FILE),
      new Identity(),
    );
    expect(await store.download('a1', FILE.length)).toBe('retry');
    const loc = await store.resolver(() => true)('a1');
    // The engine gets the address together with the only way to use it.
    expect(loc).toEqual({ url: server.mediaUrl('p1', 'a1', TOKEN), fetch: server.fetch });
    await expect(loc!.fetch!(loc!.url!)).rejects.toThrow('cannot be reached');
    expect(net.told(HERE, TOKEN)).toBe(false);
  });
});
