/**
 * What the editor sends to which server, and when. A server that is somebody's computer has to
 * show who it is before a link or a key goes there. The editor's own server is asked as ever.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocKind } from '@tandem/core';
import { FakeNetwork, Identity, json, standInPage, type Answer } from './strangers';

const HERE = 'https://quiet-lake-1234.trycloudflare.com';
const TOKEN = 'eyJwIjoieCJ9.c2VjcmV0';
const IDENTITY = 'POST /api/identity';

const right = new Identity();
const wrong = new Identity();

/** What a server that is well says to somebody it knows. */
const well: Answer = ({ what }) => {
  if (what === 'GET /api/projects/p1') return json({ id: 'p1', role: 'editor' });
  if (what === 'POST /api/projects/p1/invites') return json({ token: 'aa.bb' });
  if (what === 'GET /api/projects/p1/versions') return json([]);
  if (what.startsWith('HEAD ')) return new Response(null, { headers: { 'Upload-Offset': '0' } });
  return undefined;
};

let net: FakeNetwork;

async function load(hosted = true, href = 'https://editor.example/app/') {
  vi.resetModules();
  const page = standInPage(href, hosted);
  net = new FakeNetwork();
  return { page, api: await import('../src/session/api') };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the server an editor belongs to', () => {
  it('is asked with the requests it always was, and never who it is', async () => {
    const { api } = await load(false);
    net.put('', null, well);
    const server = api.homeServer()!;
    expect(api.isHosted()).toBe(false);
    expect(api.serverOf({ server: HERE, serverId: right.id })).toBe(server);
    // All there is in the answer of an older server.
    net.put('', null, (r) => (r.what === 'GET /api/health' ? json({ ok: true }) : well(r)));
    expect(await server.health()).toEqual({
      ok: true,
      name: '',
      version: '',
      publicUrl: null,
      create: 'open',
    });
    await server.health();
    await server.projectInfo('p1', TOKEN);
    await server.invite('p1', TOKEN, 'viewer');
    await server.probeMedia('p1', 'a1', TOKEN);
    expect(net.asked()).toEqual([
      'GET /api/health',
      'GET /api/projects/p1',
      'POST /api/projects/p1/invites',
      'HEAD /api/projects/p1/media/a1',
    ]);
    for (const { init } of net.requests) {
      expect(init.redirect).toBeUndefined();
      expect(init.credentials).toBeUndefined();
    }
    expect(net.requests[1].init).toEqual({
      signal: undefined,
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(server.room('p1', 'project', TOKEN)).toBe(
      `wss://editor.example/ws/p1/project?t=${encodeURIComponent(TOKEN)}`,
    );
    expect(server.fetch).toBeUndefined();
  });

  it('does not exist in the hosted editor, which goes by what a project says', async () => {
    const { api } = await load();
    expect(api.homeServer()).toBeNull();
    expect(api.serverOf({ server: HERE, serverId: right.id })).toBe(api.serverAt(HERE, right.id));
    for (const at of [
      {},
      { server: HERE },
      { serverId: right.id },
      { server: 'http://x', serverId: right.id },
    ])
      expect(api.serverOf(at)).toBeNull();
  });
});

describe('a server on somebody’s computer', () => {
  it('is told a link only after it has shown that it is the one', async () => {
    const { api } = await load();
    net.put(HERE, right, well);
    expect(await api.serverAt(HERE, right.id).projectInfo('p1', TOKEN)).toMatchObject({ role: 'editor' });
    expect(net.asked()).toEqual([IDENTITY, 'GET /api/projects/p1']);
    const [question, request] = net.requests;
    expect(JSON.stringify(question)).not.toContain(TOKEN);
    // Nor does either follow a redirect to somewhere else, or carry a cookie.
    for (const { init } of [question, request])
      expect(init).toMatchObject({ redirect: 'error', credentials: 'omit' });
  });

  it('is told nothing by any of the requests when somebody else answers there', async () => {
    const { api } = await load();
    // It lets everybody in, and would take whatever it is given.
    net.put(HERE, wrong, well);
    const server = api.serverAt(HERE, right.id);
    const signal = new AbortController().signal;
    const piece = { offset: 0, total: 1, mime: 'video/mp4', body: new Blob(['x']) };
    const tries: (() => Promise<unknown>)[] = [
      () => server.projectInfo('p1', TOKEN),
      () => server.createProject('Mine', TOKEN),
      () => server.deleteProject('p1', TOKEN),
      () => server.invite('p1', TOKEN, 'editor'),
      () => server.versions('p1', TOKEN),
      () => server.saveVersion('p1', TOKEN, 'v', 'me'),
      () => server.versionData('p1', TOKEN, 'v1'),
      () => server.deleteVersion('p1', TOKEN, 'v1'),
      () => server.getMedia('p1', 'a1', TOKEN, signal),
      () => server.probeMedia('p1', 'a1', TOKEN, signal),
      () => server.putMedia('p1', 'a1', TOKEN, piece, signal),
      () => server.fetch!(server.mediaUrl('p1', 'a1', TOKEN)),
    ];
    for (const go of tries) await expect(go()).rejects.toBeInstanceOf(api.NotReached);
    const room = server.room('p1', 'project', TOKEN) as () => Promise<string | null>;
    expect(await room()).toBeNull();
    expect(await server.takesKey(TOKEN)).toBeNull();
    expect(new Set(net.asked())).toEqual(new Set([IDENTITY]));
    expect(net.told(HERE, TOKEN)).toBe(false);
    expect(server.trouble).toBe('other');
  });

  it('is asked again once contact with it is old, or was lost', async () => {
    const { api } = await load();
    net.put(HERE, right, well);
    const server = api.serverAt(HERE, right.id);
    const questions = (): number => net.asked().filter((what) => what === IDENTITY).length;
    await server.projectInfo('p1', TOKEN);
    await server.projectInfo('p1', TOKEN);
    expect(questions()).toBe(1);
    vi.setSystemTime(Date.now() + 11_000);
    await server.projectInfo('p1', TOKEN);
    expect(questions()).toBe(2);

    // An open connection keeps the contact, for as long as it is open.
    server.roomOpened();
    vi.setSystemTime(Date.now() + 3600_000);
    await server.projectInfo('p1', TOKEN);
    expect(questions()).toBe(2);
    server.roomClosed();
    // By now somebody else has the address.
    net.put(HERE, wrong, well);
    const before = net.requests.length;
    await expect(server.projectInfo('p1', TOKEN)).rejects.toBeInstanceOf(api.NotReached);
    expect(net.asked().slice(before)).toEqual([IDENTITY]);
  });

  it('is asked again after a connection that did not come about, unless another one is open', async () => {
    const { api } = await load();
    net.put(HERE, right, well);
    const server = api.serverAt(HERE, right.id);
    const questions = (): number => net.asked().filter((what) => what === IDENTITY).length;
    await server.projectInfo('p1', TOKEN);
    server.roomOpened();
    server.roomFailed();
    await server.projectInfo('p1', TOKEN);
    expect(questions()).toBe(1);
    server.roomClosed();

    // It says once more who it is on its way out, and takes no connections any more.
    await server.projectInfo('p1', TOKEN);
    expect(questions()).toBe(2);
    server.roomFailed();
    net.put(HERE, wrong, well);
    const before = net.requests.length;
    await expect(server.projectInfo('p1', TOKEN)).rejects.toBeInstanceOf(api.NotReached);
    expect(net.asked().slice(before)).toEqual([IDENTITY]);
  });

  it('has to show it anew after a request that got no answer, or one from something in front of it', async () => {
    const { api } = await load();
    const server = api.serverAt(HERE, right.id);
    const heard = vi.fn();
    server.subscribe(heard);
    for (const bad of [
      () => Promise.reject(new TypeError('Failed to fetch')),
      () => Promise.resolve(new Response('<h1>Bad gateway</h1>', { status: 502 })),
      () => Promise.resolve(new Response('<h1>Not here</h1>', { status: 404 })),
      () => Promise.resolve(new Response('<h1>Welcome</h1>')),
    ]) {
      net.put(HERE, right, well);
      await server.projectInfo('p1', TOKEN);
      expect(server.inContact).toBe(true);
      net.put(HERE, right, (r) => (r.what === IDENTITY ? undefined : bad()));
      heard.mockClear();
      await expect(server.projectInfo('p1', TOKEN)).rejects.toThrow();
      expect(server.inContact).toBe(false);
      expect(heard).toHaveBeenCalled();
    }
    // What the server itself refuses costs nothing: it is there, and has said so.
    net.put(HERE, right, well);
    await server.projectInfo('p1', TOKEN);
    net.put(HERE, right, () => json({ error: 'no such project' }, 404));
    await expect(server.projectInfo('p1', TOKEN)).rejects.toMatchObject({ status: 404, answered: true });
    expect(server.inContact).toBe(true);
  });

  it('does not count an answer that was on its way when contact was lost', async () => {
    const { api } = await load();
    let answers = 0;
    const server = api.serverAt(HERE, right.id);
    net.put(HERE, right, async (r) => {
      // The connection drops while the server is still thinking about the first question.
      if (r.what === IDENTITY && ++answers === 1) server.lose();
      return undefined as never;
    });
    expect(await server.identify()).toBe('same');
    expect(answers).toBe(2);
  });

  it('is asked again when contact is lost between its answer and what was to be sent on it', async () => {
    const { api } = await load();
    const server = api.serverAt(HERE, right.id);
    net.put(HERE, right, well);
    // Whoever hears that contact holds finds out at once that it does not, and somebody else is there.
    const stop = server.subscribe(() => {
      stop();
      server.lose();
      net.put(HERE, wrong, well);
    });
    await expect(server.projectInfo('p1', TOKEN)).rejects.toBeInstanceOf(api.NotReached);
    expect(net.told(HERE, TOKEN)).toBe(false);
  });

  it('is not taken for the one by an answer that is older than the latest', async () => {
    const { api } = await load();
    const server = api.serverAt(HERE, right.id);
    let go = (): void => {};
    const held = new Promise<void>((resolve) => (go = resolve));
    let asked = 0;
    net.put(HERE, right, async ({ what, init }) => {
      if (what !== IDENTITY || ++asked > 1) return undefined as never;
      const { address, nonce } = JSON.parse(String(init.body));
      await held;
      return json(right.answer(address, nonce));
    });
    const early = server.identify();
    await vi.waitFor(() => expect(asked).toBe(1));
    // Somebody else has the address by now, and says so to whoever pressed for it.
    net.put(HERE, wrong, well);
    expect(await server.identify(new AbortController().signal)).toBe('other');
    // What the first said before it went comes only now.
    go();
    expect(await early).toBe('other');
    expect(server.inContact).toBe(false);
    await expect(server.projectInfo('p1', TOKEN)).rejects.toBeInstanceOf(api.NotReached);
    expect(net.told(HERE, TOKEN)).toBe(false);
  });

  it('is said to be away, or another, and why', async () => {
    const { api } = await load();
    const trouble = async (answer: Answer | null, identity: Identity | null = null) => {
      if (answer) net.put(HERE, identity, answer);
      else net.drop(HERE);
      vi.setSystemTime(Date.now() + 5000);
      const server = api.serverAt(HERE, right.id);
      return [await server.identify(), server.trouble];
    };
    expect(await trouble(null)).toEqual(['unknown', 'silent']);
    expect(await trouble(() => undefined, wrong)).toEqual(['other', 'other']);
    // A signature over another address, passed on by whoever has this one.
    const relayed: Answer = ({ init }) =>
      json(right.answer('https://real.example', JSON.parse(String(init.body)).nonce));
    expect(await trouble(relayed)).toEqual(['other', 'other']);
    // One that was made for an earlier question.
    expect(await trouble(() => json(right.answer(HERE, 'n'.repeat(43))))).toEqual(['other', 'other']);
    // A server of ours from before there were identities.
    expect(await trouble(() => json({ error: 'not found' }, 404))).toEqual(['other', 'other']);
    expect(await trouble(() => json({ error: 'unknown address' }, 421))).toEqual(['unknown', 'unaddressed']);
    expect(await trouble(() => json({ error: 'busy' }, 503))).toEqual(['unknown', 'odd']);
    expect(await trouble(() => new Response('<h1>hi</h1>'))).toEqual(['unknown', 'odd']);
    expect(await trouble(() => new Response('nope', { status: 404 }))).toEqual(['unknown', 'odd']);
    expect(await trouble(() => undefined, right)).toEqual(['same', null]);
  });

  it('is not one that a page over plain HTTP can recognise', async () => {
    const { api } = await load();
    net.put(HERE, right, well);
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    const server = api.serverAt(HERE, right.id);
    expect(await server.identify()).toBe('unknown');
    expect(server.trouble).toBe('insecure');
    await expect(server.projectInfo('p1', TOKEN)).rejects.toBeInstanceOf(api.NotReached);
    expect(net.requests).toEqual([]);
  });

  it('is believed only so far in what it answers', async () => {
    const { api } = await load();
    const server = api.serverAt(HERE, right.id);
    const answers = (answer: () => Response): void =>
      net.put(HERE, right, (r) => (r.what === IDENTITY ? undefined : answer()));
    // A role nobody has heard of is no answer, and is no refusal either.
    answers(() => json({ role: 'admin' }));
    await expect(server.projectInfo('p1', TOKEN)).rejects.toBeInstanceOf(api.NotReached);
    // An answer without an end is not read to it.
    let read = 0;
    const endless = () =>
      new ReadableStream<Uint8Array>({
        pull(c) {
          read += 65_536;
          c.enqueue(new Uint8Array(65_536).fill(32));
        },
      });
    answers(() => new Response(endless(), { headers: { 'Content-Type': 'application/json' } }));
    await expect(server.projectInfo('p1', TOKEN)).rejects.toBeInstanceOf(api.NotReached);
    expect(read).toBeLessThan(1024 * 1024);
    read = 0;
    answers(() => new Response(endless()));
    await expect(server.versionData('p1', TOKEN, 'v1')).rejects.toThrow('too large');
    expect(read).toBeLessThan(80 * 1024 * 1024);
    // An error is a line of text on a screen.
    answers(() => json({ error: 'E'.repeat(50_000) }, 400));
    const err = await server.projectInfo('p1', TOKEN).catch((e: Error) => e);
    expect((err as Error).message).toHaveLength(200);
    // An id and a token go into addresses and links.
    answers(() => json({ id: '../../x', token: 'a.b' }));
    await expect(server.createProject('Mine')).rejects.toBeInstanceOf(api.NotReached);
    answers(() => json({ token: 'a.b&s=https://evil.example' }));
    await expect(server.invite('p1', TOKEN, 'viewer')).rejects.toBeInstanceOf(api.NotReached);
    answers(() => json([{ id: 'v1', name: { toString: 'x' }, author: 'me', createdAt: 1 }]));
    await expect(server.versions('p1', TOKEN)).rejects.toBeInstanceOf(api.NotReached);
  });

  it('says of a create key whether it takes it, and makes no project for the question', async () => {
    const { api } = await load();
    const server = api.serverAt(HERE, right.id);
    const answer = (status: number, body: unknown = { error: 'said so' }) =>
      net.put(HERE, right, (r) => {
        if (r.what !== 'POST /api/projects') return undefined;
        expect(typeof JSON.parse(String(r.init.body)).name).toBe('number');
        return json(body, status);
      });
    answer(400);
    expect(await server.takesKey('key')).toBe(true);
    for (const no of [401, 403]) {
      answer(no);
      expect(await server.takesKey('key')).toBe(false);
    }
    answer(503);
    expect(await server.takesKey('key')).toBeNull();
    net.drop(HERE);
    expect(await server.takesKey('key')).toBeNull();
  });

  it('gives the address of a room only while it is known to be there', async () => {
    const { api } = await load();
    net.put(HERE, right, well);
    const server = api.serverAt(HERE, right.id);
    const room = (kind: DocKind) => (server.room('p1', kind, TOKEN) as () => Promise<string | null>)();
    expect(await room('review')).toBe(
      `wss://quiet-lake-1234.trycloudflare.com/ws/p1/review?t=${encodeURIComponent(TOKEN)}`,
    );
    server.roomOpened();
    server.roomClosed();
    net.put(HERE, wrong);
    expect(await room('project')).toBeNull();
  });
});

describe('a server on this computer', () => {
  const LOCAL = 'http://localhost:8787';
  const permission = (state: string | null): { state: string; change(to: string): void } => {
    const heard = new Set<() => void>();
    const status = {
      state: state ?? '',
      addEventListener: (_: string, fn: () => void) => heard.add(fn),
      removeEventListener: (_: string, fn: () => void) => heard.delete(fn),
      change(to: string) {
        status.state = to;
        for (const fn of Array.from(heard)) fn();
      },
    };
    const query = vi.fn(async ({ name }: { name: string }) => {
      // Asking about the older name brings down the browsers that knew it.
      expect(name).toBe('loopback-network');
      if (state === null) throw new TypeError('unknown name');
      return status;
    });
    vi.stubGlobal('navigator', { permissions: { query } });
    return status;
  };

  it('is not asked in the background while the browser would put a question to the person', async () => {
    const { api } = await load();
    net.put(LOCAL, right, well);
    const status = permission('prompt');
    const server = api.serverAt(LOCAL, right.id);
    expect(await server.identify()).toBe('unknown');
    expect(server.trouble).toBe('ask');
    expect(await server.health(true)).toBeNull();
    await expect(server.projectInfo('p1', TOKEN)).rejects.toBeInstanceOf(api.NotReached);
    expect(net.requests).toEqual([]);

    vi.setSystemTime(Date.now() + 2000);
    status.state = 'denied';
    expect(await server.identify()).toBe('unknown');
    expect(server.trouble).toBe('refused');
    expect(net.requests).toEqual([]);

    vi.setSystemTime(Date.now() + 2000);
    status.state = 'granted';
    expect(await server.identify()).toBe('same');
  });

  it('is asked where the browser has no such question, and by a page that came from this computer', async () => {
    const { api } = await load();
    net.put(LOCAL, right, well);
    permission(null);
    expect(await api.serverAt(LOCAL, right.id).identify()).toBe('same');

    const near = await load(true, 'http://localhost:5373/');
    net.put(LOCAL, right, well);
    permission('prompt');
    expect(await near.api.serverAt(LOCAL, right.id).identify()).toBe('same');
  });

  it('is waited for without a limit while the person reads the question', async () => {
    await load();
    vi.useFakeTimers();
    const { limitForPress } = await import('../src/session/localNetwork');
    const status = permission('prompt');
    const asked: boolean[] = [];
    const limit = await limitForPress(LOCAL, new AbortController().signal, (on) => asked.push(on));
    vi.advanceTimersByTime(10 * 60_000);
    expect(limit.signal.aborted).toBe(false);
    expect(asked).toEqual([true]);
    status.change('granted');
    expect(asked).toEqual([true, false]);
    vi.advanceTimersByTime(4999);
    expect(limit.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(limit.signal.aborted).toBe(true);
    limit.end();

    // Where the browser does not say whether it asks, a minute.
    permission(null);
    const unsure = await limitForPress(LOCAL, new AbortController().signal);
    vi.advanceTimersByTime(59_999);
    expect(unsure.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(unsure.signal.aborted).toBe(true);
    // And anywhere else there is no question to wait for.
    const far = await limitForPress(HERE, new AbortController().signal);
    vi.advanceTimersByTime(5000);
    expect(far.signal.aborted).toBe(true);
  });
});
