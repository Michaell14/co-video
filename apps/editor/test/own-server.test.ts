/** Connecting an editor to one's own server, and where projects are shared from after that. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConnectLink } from '../src/session/links';
import { FakeNetwork, Identity, json, standInPage, type Answer, type FakePage } from './strangers';

const OWN_KEY = 'tandem.own-server.v1';
const LOCAL = 'http://localhost:8787';
const PUBLIC = 'https://quiet-lake-1234.trycloudflare.com';
const KEY = 'k'.repeat(43);
const mine = new Identity();
const other = new Identity();

let net: FakeNetwork;
let page: FakePage;

/** What the page of the editor can be told about programs on this computer. */
const permission = (state: string) => {
  const status = Object.assign(new EventTarget(), {
    state,
    answer(next: string): void {
      status.state = next;
      status.dispatchEvent(new Event('change'));
    },
  });
  vi.stubGlobal('navigator', { permissions: { query: async () => status } });
  return status;
};

async function load(hosted = true, href = 'https://editor.example/app/') {
  vi.resetModules();
  page = standInPage(href, hosted);
  permission('granted');
  net = new FakeNetwork();
  const [own, place, { registry }] = await Promise.all([
    import('../src/session/ownServer'),
    import('../src/session/place'),
    import('../src/session/registry'),
  ]);
  return { ...own, ...place, registry };
}

/** A server that takes `key`, and says where it is reached. */
const server =
  (key = KEY, health: object = {}): Answer =>
  ({ what, init }) => {
    if (what === 'GET /api/health')
      return json({ ok: true, name: 'tandem', version: '1', create: 'key', publicUrl: PUBLIC, ...health });
    if (what !== 'POST /api/projects') return undefined;
    const sent = (init.headers as Record<string, string>).Authorization;
    if (!sent) return json({ error: 'a key is needed' }, 401);
    if (sent !== `Bearer ${key}`) return json({ error: 'wrong key' }, 403);
    return json({ error: '"name" must be a string' }, 400);
  };

const link = (more: Partial<ConnectLink> = {}): ConnectLink => ({
  screen: 'connect',
  port: 8787,
  server: PUBLIC,
  serverId: mine.id,
  key: KEY,
  ...more,
});
const signal = (): AbortSignal => new AbortController().signal;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the own server', () => {
  it('is kept in the browser, and read with suspicion', async () => {
    const { ownServer } = await load();
    expect(ownServer.get()).toBeNull();
    const own = { base: LOCAL, serverId: mine.id, key: KEY, publicUrl: PUBLIC };
    ownServer.set(own);
    expect(JSON.parse(page.storage.getItem(OWN_KEY)!)).toEqual(own);

    const heard = vi.fn();
    ownServer.subscribe(heard);
    for (const bad of [
      'junk',
      'null',
      '7',
      JSON.stringify({ ...own, base: 'http://evil.example' }),
      JSON.stringify({ ...own, serverId: 'x' }),
      JSON.stringify({ ...own, key: '' }),
      // That of an editor with a server of its own says nothing in this one.
      JSON.stringify({ ...own, base: '' }),
    ]) {
      page.otherTab(OWN_KEY, bad);
      expect(ownServer.get(), bad).toBeNull();
    }
    page.otherTab(OWN_KEY, JSON.stringify({ ...own, publicUrl: 'javascript:1' }));
    expect(ownServer.get()).toEqual({ ...own, publicUrl: null });
    expect(heard).toHaveBeenCalledTimes(8);
    ownServer.forget();
    expect(page.storage.getItem(OWN_KEY)).toBeNull();
  });

  it('goes along when it turns up at another address, unless it is on this computer', async () => {
    const { ownServer } = await load();
    const own = { base: PUBLIC, serverId: mine.id, key: KEY, publicUrl: null };
    ownServer.set(own);
    ownServer.moved(other.id, 'https://new.example');
    expect(ownServer.get()!.base).toBe(PUBLIC);
    ownServer.moved(mine.id, 'https://new.example');
    expect(ownServer.get()!.base).toBe('https://new.example');
    ownServer.set({ ...own, base: LOCAL });
    ownServer.moved(mine.id, 'https://new.example');
    expect(ownServer.get()!.base).toBe(LOCAL);
  });
});

describe('connecting', () => {
  it('keeps the server once it has shown who it is and taken the key', async () => {
    const { connectOwnServer, targetHere, ownServer, registry } = await load();
    net.put(LOCAL, mine, server());
    // Shared from this computer when it had another address.
    registry.upsert({ id: 'p1', token: 'a.b', server: 'https://old.example', serverId: mine.id });
    registry.upsert({ id: 'p2', token: 'c.d', server: 'https://old.example', serverId: other.id });
    const own = { base: LOCAL, serverId: mine.id, key: KEY, publicUrl: PUBLIC };
    expect(await connectOwnServer(targetHere(link())!, { cancel: signal() })).toEqual({
      step: 'connected',
      own,
    });
    expect(ownServer.get()).toEqual(own);
    expect(net.asked()[0]).toBe('POST /api/identity');
    expect(registry.get('p1')!.server).toBe(LOCAL);
    expect(registry.get('p2')!.server).toBe('https://old.example');
  });

  it('says what stood in the way, and then has sent no key and kept nothing', async () => {
    const { connectOwnServer, mayGoOverInternet, ownServer, targetHere } = await load();
    vi.useFakeTimers({ toFake: ['Date'] });
    const target = targetHere(link())!;
    const attempt = async (identity: Identity | null, answer: Answer | null) => {
      if (answer) net.put(LOCAL, identity, answer);
      else net.drop(LOCAL);
      vi.setSystemTime(Date.now() + 60_000);
      const outcome = await connectOwnServer(target, { cancel: signal() });
      expect(ownServer.get()).toBeNull();
      return [outcome.step, mayGoOverInternet(outcome)];
    };
    expect(await attempt(null, null)).toEqual(['nobody', true]);
    expect(await attempt(null, () => new Response('<h1>My printer</h1>'))).toEqual(['odd', false]);
    // A link that leads to somebody else's server is no reason to go there by another way.
    expect(await attempt(other, server())).toEqual(['other', false]);
    expect(await attempt(null, () => json({ error: 'unknown address' }, 421))).toEqual([
      'unaddressed',
      false,
    ]);
    expect(net.told(LOCAL, KEY)).toBe(false);
    expect(await attempt(mine, server('another key'.padEnd(40, '-')))).toEqual(['key', false]);
    permission('denied');
    expect(await attempt(null, null)).toEqual(['refused', true]);
  });

  it('tells an answer that has not come from a program that is not there', async () => {
    const { connectOwnServer, mayGoOverInternet, targetHere } = await load();
    const target = targetHere(link())!;
    // Nothing listens on the port, or the question was closed: the request fails the same way.
    const status = permission('prompt');
    const unanswered = await connectOwnServer(target, { cancel: signal() });
    expect(unanswered).toEqual({ step: 'unanswered' });
    expect(mayGoOverInternet(unanswered)).toBe(true);
    status.answer('granted');
    expect(await connectOwnServer(target, { cancel: signal() })).toEqual({ step: 'nobody' });
  });

  it('hears of an answer that comes later, until nobody waits for it', async () => {
    const { answeredAnew } = await import('../src/session/localNetwork');
    const status = permission('prompt');
    const heard: string[] = [];
    const giveUp = new AbortController();
    void answeredAnew(giveUp.signal).then(() => heard.push('given up'));
    void answeredAnew(signal()).then(() => heard.push('waiting'));
    await Promise.resolve();
    giveUp.abort();
    await new Promise((r) => setTimeout(r));
    status.answer('granted');
    await new Promise((r) => setTimeout(r));
    expect(heard).toEqual(['waiting']);
  });

  it('is given up when the person says so', async () => {
    const { connectOwnServer, ownServer, targetHere } = await load();
    const giveUp = new AbortController();
    net.put(LOCAL, mine, (r) => {
      giveUp.abort();
      return server()(r);
    });
    const outcome = await connectOwnServer(targetHere(link())!, { cancel: giveUp.signal });
    expect(outcome).toEqual({ step: 'cancelled' });
    expect(ownServer.get()).toBeNull();
  });

  it('asks before another server takes the place of the one there is', async () => {
    const { connectOwnServer, connectsByItself, ownServer, targetHere } = await load();
    const own = { base: PUBLIC, serverId: other.id, key: 'o'.repeat(43), publicUrl: null };
    ownServer.set(own);
    net.put(LOCAL, mine, server());
    const target = targetHere(link())!;
    expect(await connectsByItself(target)).toBe(false);
    expect(await connectOwnServer(target, { cancel: signal() })).toEqual({ step: 'replaces', own });
    expect(net.requests).toEqual([]);
    expect(ownServer.get()).toEqual(own);
    const outcome = await connectOwnServer(target, { cancel: signal(), replace: true });
    expect(outcome.step).toBe('connected');
    expect(ownServer.get()!.serverId).toBe(mine.id);

    // The very same one needs neither a question nor a press, as long as the browser has none.
    expect(await connectsByItself(target)).toBe(true);
    expect(await connectsByItself({ ...target, key: 'x'.repeat(43) })).toBe(false);
    permission('prompt');
    expect(await connectsByItself(target)).toBe(false);
  });

  it('goes to this computer first, and over the internet only by another target', async () => {
    const { targetHere, targetOverInternet } = await load();
    expect(targetHere(link())).toEqual({ base: LOCAL, serverId: mine.id, key: KEY });
    expect(targetOverInternet(link())).toEqual({ base: PUBLIC, serverId: mine.id, key: KEY });
    expect(targetHere(link({ port: null }))).toBeNull();
    expect(targetOverInternet(link({ server: null }))).toBeNull();
    for (const missing of [{ key: null }, { serverId: null }]) {
      expect(targetHere(link(missing))).toBeNull();
      expect(targetOverInternet(link(missing))).toBeNull();
    }
  });

  it('needs the key alone in the editor that the server itself gives out', async () => {
    const { connectOwnServer, ownServer, publishPlace, targetHere, targetOverInternet } = await load(
      false,
      'http://localhost:8787/app/',
    );
    net.put('', null, server());
    net.put(LOCAL, mine, server());
    const only = link({ port: null, server: null, serverId: null });
    expect(targetOverInternet(link())).toBeNull();
    expect((await publishPlace(true)).state).toBe('key');
    const outcome = await connectOwnServer(targetHere(only)!, { cancel: signal() });
    expect(outcome.step).toBe('connected');
    expect(ownServer.get()).toEqual({ base: '', serverId: mine.id, key: KEY, publicUrl: PUBLIC });
    expect(await publishPlace(true)).toMatchObject({ state: 'ready', key: KEY, publicUrl: PUBLIC });
  });
});

describe('where a project would be shared from', () => {
  it('is the server the editor belongs to, as far as that lets people', async () => {
    const { answers, publishPlace } = await load(false, 'https://studio.example/app/');
    const state = async (answer: Answer | null) => {
      if (answer) net.put('', null, answer);
      else net.drop('');
      const place = await publishPlace(true);
      return [place.state, answers(place.state)];
    };
    expect(await state(null)).toEqual(['away', false]);
    // What a server said before it could say more: everybody may.
    expect(await state(() => json({ ok: true }))).toEqual(['ready', true]);
    expect(await state(server(KEY, { create: 'open' }))).toEqual(['ready', true]);
    expect(await state(server(KEY, { create: 'closed' }))).toEqual(['closed', true]);
    expect(await state(server())).toEqual(['key', true]);
    expect(await state(() => new Response('<h1>hi</h1>'))).toEqual(['away', false]);
  });

  it('is the own server in the hosted editor, once that has shown who it is', async () => {
    const { ownServer, publishPlace } = await load();
    vi.useFakeTimers({ toFake: ['Date'] });
    expect((await publishPlace()).state).toBe('none');
    ownServer.set({ base: LOCAL, serverId: mine.id, key: KEY, publicUrl: null });
    expect((await publishPlace()).state).toBe('away');
    const later = (): unknown => vi.setSystemTime(Date.now() + 60_000);
    later();
    net.put(LOCAL, other, server());
    expect((await publishPlace()).state).toBe('away');
    later();
    net.put(LOCAL, mine, server());
    expect(await publishPlace()).toMatchObject({ state: 'ready', key: KEY, publicUrl: PUBLIC });
    // A server that lets anyone in has no use for the key, and is not shown it.
    net.put(LOCAL, mine, server(KEY, { create: 'open' }));
    expect(await publishPlace()).toMatchObject({ state: 'ready', key: null });
    later();
    permission('prompt');
    expect((await publishPlace()).state).toBe('ask');
    // Said no to, it is not simply away: the person can change that, and not by starting anything.
    later();
    permission('denied');
    expect((await publishPlace()).state).toBe('refused');
  });

  it('tells whose server a shared project is on', async () => {
    const { ownServer, whereabouts } = await load();
    ownServer.set({ base: LOCAL, serverId: mine.id, key: KEY, publicUrl: null });
    expect(whereabouts({ token: null })).toBeNull();
    expect(whereabouts({ token: 'a.b', server: LOCAL, serverId: mine.id })).toEqual({
      whose: 'mine',
      by: null,
      host: 'localhost:8787',
    });
    expect(whereabouts({ token: 'a.b', server: PUBLIC, serverId: other.id, by: 'Ada' })).toEqual({
      whose: 'theirs',
      by: 'Ada',
      host: new URL(PUBLIC).host,
    });
    const home = await load(false);
    expect(home.whereabouts({ token: 'a.b' })).toEqual({ whose: 'home', by: null, host: null });
  });
});
