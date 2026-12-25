import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Pasted, ProjectLink } from '../src/session/links';
import { standInPage } from './strangers';

const HOSTED = 'https://editor.example/co-video/app/';
const ID = 'AbCdEfGhIjKlMnOpQrStUv';
const KEY = 'k'.repeat(43);
const SERVER = 'https://quiet-lake-1234.trycloudflare.com';
const TOKEN = 'eyJwIjoieCJ9.sig_-1';

async function load(href = HOSTED, hosted = true) {
  vi.resetModules();
  standInPage(href, hosted);
  return import('../src/session/links');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('reading an address', () => {
  const link = (more: Partial<ProjectLink>): ProjectLink => ({
    screen: 'project',
    projectId: 'p1',
    token: TOKEN,
    server: null,
    serverId: null,
    by: null,
    ...more,
  });

  it('knows a project by its id, with or without a key', async () => {
    const { readRoute } = await load();
    expect(readRoute('#/p/p1')).toEqual(link({ token: null }));
    expect(readRoute('#/p/p1?')).toEqual(link({ token: null }));
    expect(readRoute(`#/p/p1?t=${TOKEN}`)).toEqual(link({}));
  });

  it('reads the server and the sender of a link to the hosted editor', async () => {
    const { readRoute } = await load();
    const all = `#/p/p1?t=${TOKEN}&s=${encodeURIComponent(SERVER)}&v=${ID}&by=${encodeURIComponent('Zoë & Co')}`;
    expect(readRoute(all)).toEqual(link({ server: SERVER, serverId: ID, by: 'Zoë & Co' }));
    // A name is a label, however long somebody made it.
    const long = readRoute(`#/p/p1?t=${TOKEN}&by=${'n'.repeat(5000)}`) as ProjectLink;
    expect(long.by!.length).toBeLessThan(100);
  });

  it('takes no server from a link where the editor has one of its own', async () => {
    const { readRoute } = await load('http://localhost:5173/', false);
    expect(readRoute(`#/p/p1?t=${TOKEN}&s=${SERVER}&v=${ID}&by=Ada`)).toEqual(link({ by: 'Ada' }));
  });

  it('lets in the addresses a server can have, and no others', async () => {
    const { readRoute } = await load();
    const named = (s: string): string | null =>
      (readRoute(`#/p/p1?t=${TOKEN}&s=${encodeURIComponent(s)}&v=${ID}`) as ProjectLink).server;
    expect(named(`${SERVER}/`)).toBe(SERVER);
    for (const no of [
      'http://quiet-lake-1234.trycloudflare.com',
      `${SERVER}/path`,
      `${SERVER}?x=1`,
      'https://user@evil.example',
      'javascript:alert(1)',
      '//evil.example',
      'evil.example',
      'http://127.0.0.1:8787',
      // Nobody else has any business on this computer, so no link of theirs leads there.
      'http://localhost:8787',
    ])
      expect(named(no), no).toBeNull();
    const id = (v: string): string | null => (readRoute(`#/p/p1?v=${v}`) as ProjectLink).serverId;
    expect(id(ID)).toBe(ID);
    expect(id('short')).toBeNull();
  });

  it('lets a page that came from this computer reach servers on it', async () => {
    const { readRoute } = await load('http://localhost:5373/');
    const route = readRoute(`#/p/p1?t=${TOKEN}&s=http://localhost:9000&v=${ID}`);
    expect(route).toEqual(link({ server: 'http://localhost:9000', serverId: ID }));
  });

  it('reads a connect link, and leaves out whatever is not written as it should be', async () => {
    const { readRoute } = await load();
    expect(readRoute(`#/connect?l=8787&s=${encodeURIComponent(SERVER)}&k=${KEY}&v=${ID}`)).toEqual({
      screen: 'connect',
      port: 8787,
      server: SERVER,
      serverId: ID,
      key: KEY,
    });
    const nothing = { screen: 'connect', port: null, server: null, serverId: null, key: null };
    expect(readRoute('#/connect')).toEqual(nothing);
    expect(readRoute('#/connect?l=99999&s=http://evil.example&k=short&v=x')).toEqual(nothing);
    expect(readRoute('#/connect?l=80@evil.example')).toEqual(nothing);
  });

  it('knows the other screens, and takes anything else for the home screen', async () => {
    const { readRoute } = await load();
    expect(readRoute('#/shared')).toEqual({ screen: 'shared' });
    for (const hash of ['', '#/', '#/p/', '#/p/a b', '#/connected', '#/sharedx', '#nonsense'])
      expect(readRoute(hash), hash).toEqual({ screen: 'home' });
  });
});

describe('making a link', () => {
  it('writes what it reads', async () => {
    const { projectLink, readRoute } = await load();
    const made = projectLink(`${HOSTED}#/p/other?t=old`, 'p1', TOKEN, {
      server: SERVER,
      serverId: ID,
      by: 'Zoë & Co?#',
    });
    expect(made.startsWith(`${HOSTED}#/p/p1?t=`)).toBe(true);
    expect(readRoute(made.slice(made.indexOf('#')))).toEqual({
      screen: 'project',
      projectId: 'p1',
      token: TOKEN,
      server: SERVER,
      serverId: ID,
      by: 'Zoë & Co?#',
    });
  });

  it('writes the link it always wrote where the editor has a server of its own', async () => {
    const { projectLink } = await load('http://localhost:5173/', false);
    expect(projectLink('http://localhost:5173/#/p/p1', 'p1', TOKEN)).toBe(
      `http://localhost:5173/#/p/p1?t=${TOKEN}`,
    );
  });

  it('tells a link that works on this computer only', async () => {
    const { onlyOnThisComputer } = await load();
    expect(onlyOnThisComputer(`${HOSTED}#/p/p1?t=x&s=${SERVER}`)).toBe(false);
    expect(onlyOnThisComputer(`${HOSTED}#/p/p1?t=x&s=http%3A%2F%2Flocalhost%3A8787`)).toBe(true);
    for (const host of ['localhost', '127.0.0.1', '[::1]'])
      expect(onlyOnThisComputer(`http://${host}:8787/app/#/p/p1?t=x`), host).toBe(true);
  });
});

describe('a pasted link', () => {
  const elsewhere = (url: string): Pasted => ({ elsewhere: { host: new URL(url).host, url } });

  it('opens here when it is for this page, however it was broken on the way', async () => {
    const { readPasted } = await load();
    const hash = `#/p/p1?t=${TOKEN}&s=${encodeURIComponent(SERVER)}&v=${ID}`;
    for (const text of [`${HOSTED}${hash}`, `  ${HOSTED}${hash}\n`, `${HOSTED}index.html${hash}`, hash])
      expect(readPasted(text), text).toEqual({ here: hash });
    expect(readPasted(`${HOSTED}${hash.slice(0, 20)}\n  ${hash.slice(20)}`)).toEqual({ here: hash });
    expect(readPasted(`${HOSTED}#/connect?k=${KEY}`)).toEqual({ here: `#/connect?k=${KEY}` });
    // Copied out of a chat, with who sent it.
    expect(readPasted(`Mia, 10:32: ${HOSTED}${hash}`)).toEqual({ here: hash });
  });

  it('opens on its own page when that is another one', async () => {
    const { readPasted } = await load();
    const other = `https://someone.example/app/#/p/p1?t=${TOKEN}`;
    expect(readPasted(other)).toEqual(elsewhere(other));
    // The same host is not the same page.
    const beside = `https://editor.example/other/#/p/p1?t=${TOKEN}`;
    expect(readPasted(beside)).toEqual(elsewhere(beside));
  });

  it('opens in an editor with a server of its own, by whatever name that was reached', async () => {
    const { readPasted } = await load('http://localhost:8787/app/', false);
    const hash = `#/p/p1?t=${TOKEN}`;
    expect(readPasted(`${SERVER}/app/${hash}`)).toEqual({ here: hash });
    // One that names its server is for the hosted editor.
    const hosted = `${HOSTED}${hash}&s=${encodeURIComponent(SERVER)}&v=${ID}`;
    expect(readPasted(hosted)).toEqual(elsewhere(hosted));
    expect(readPasted(hosted, 'https://editor.example')).toEqual({ here: hosted.slice(hosted.indexOf('#')) });
  });

  it('is none when it leads to no project', async () => {
    const { readPasted } = await load();
    for (const text of [
      '',
      'hello',
      HOSTED,
      `${HOSTED}#/`,
      `${HOSTED}#/shared`,
      `javascript:alert(1)//#/p/p1`,
    ])
      expect(readPasted(text), text).toBeNull();
  });
});
