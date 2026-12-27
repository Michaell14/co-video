import { chmod, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkIdentity, newNonce, serverIdOf } from '@tandem/core';
import type { IdentityAnswer } from '@tandem/core';
import { loadOrCreateSecret } from '../src/auth';
import { loadOrCreateIdentity } from '../src/identity';
import { createTandemServer } from '../src/server';
import type { TandemServer } from '../src/server';
import { tempDir, useServers } from './helpers';

const { start } = useServers();
const PUBLIC = 'https://quiet-lake-1234.trycloudflare.com';

/**
 * Ask a server who it is. The request goes to `host` with the headers given and nothing else
 * (`fetch` insists on a `Host` of its own).
 */
function ask(
  server: TandemServer,
  body: unknown,
  headers: Record<string, string> = {},
  host = '127.0.0.1',
): Promise<{ status: number; body: unknown; headers: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host,
        port: server.port,
        method: 'POST',
        path: '/api/identity',
        headers: { Host: `localhost:${server.port}`, 'Content-Type': 'application/json', ...headers },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8').on('data', (chunk: string) => (text += chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: JSON.parse(text), headers: res.headers }),
        );
      },
    );
    req.on('error', reject);
    req.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
}

describe('the identity of the server', () => {
  it('is not signed any more once the server is stopping, for the address is somebody else’s next', async () => {
    const { server } = await start();
    const address = `http://localhost:${server.port}`;
    const answer = new Promise<{ status?: number; text: string }>((resolve, reject) => {
      const req = request(
        `http://127.0.0.1:${server.port}/api/identity`,
        { method: 'POST', headers: { Host: `localhost:${server.port}`, 'Content-Type': 'application/json' } },
        (res) => {
          let text = '';
          res.setEncoding('utf8').on('data', (chunk: string) => (text += chunk));
          res.on('end', () => resolve({ status: res.statusCode, text }));
        },
      );
      req.on('error', reject);
      // The question is begun while the server runs, and ends when it is about to go.
      req.write('{', () => {
        void ask(server, { address, nonce: newNonce() }).then(({ status }) => {
          expect(status).toBe(200);
          void server.close();
          req.end(JSON.stringify({ address, nonce: newNonce() }).slice(1));
        }, reject);
      });
    });
    const { status, text } = await answer;
    expect(status).toBe(503);
    expect(text).not.toContain('signature');
  });

  it('is signed for its public address, whatever Host says', async () => {
    const { server } = await start({ publicUrl: PUBLIC });
    const nonce = newNonce();
    const proxied: Record<string, string> = { Host: 'internal.example:80', 'X-Forwarded-For': '203.0.113.9' };
    for (const headers of [{}, proxied]) {
      const res = await ask(server, { address: PUBLIC, nonce }, headers);
      expect(res.status).toBe(200);
      expect(Object.keys(res.body as object).sort()).toEqual(['server', 'signature']);
      expect(await checkIdentity(res.body, PUBLIC, nonce)).toBe(server.id);
      expect(res.headers['cache-control']).toBe('no-store');
    }
    expect(server.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('is not signed for an address of somebody else, so passing a question on gives nothing', async () => {
    const { server } = await start({ publicUrl: PUBLIC });
    for (const address of [
      'https://evil.example',
      'http://quiet-lake-1234.trycloudflare.com',
      `${PUBLIC}:8443`,
      `http://127.0.0.1:${server.port}`,
      `http://localhost:${server.port + 1}`,
      `https://localhost:${server.port}`,
    ]) {
      const res = await ask(server, { address, nonce: newNonce() });
      expect(res, address).toMatchObject({ status: 421, body: { error: expect.any(String) } });
      expect(res.body).not.toHaveProperty('signature');
    }
  });

  it('is signed for localhost only when nobody stands in between', async () => {
    const { server } = await start({ publicUrl: PUBLIC });
    const address = `http://localhost:${server.port}`;
    const nonce = newNonce();
    const direct = await ask(server, { address, nonce });
    expect(await checkIdentity(direct.body, address, nonce)).toBe(server.id);

    // What a tunnel makes of a request from outside: it comes from this computer as well.
    for (const headers of [
      { 'X-Forwarded-For': '203.0.113.9' },
      { Forwarded: 'for=203.0.113.9' },
      { 'CF-Connecting-IP': '203.0.113.9' },
      { Host: 'quiet-lake-1234.trycloudflare.com' },
      { Host: `127.0.0.1:${server.port}` },
      { Host: 'localhost' },
    ] as Record<string, string>[]) {
      expect(await ask(server, { address, nonce }, headers)).toMatchObject({ status: 421 });
    }

    // Not even when somebody called the local address the public one.
    server.setPublicUrl(address);
    const relayed = await ask(server, { address, nonce }, { 'X-Forwarded-For': '203.0.113.9' });
    expect(relayed.status).toBe(421);
  });

  // The address this computer has on its network, as others there would dial it.
  const outside = Object.values(networkInterfaces())
    .flatMap((all) => all ?? [])
    .find((one) => one.family === 'IPv4' && !one.internal)?.address;
  it.skipIf(!outside)('is not signed for localhost when somebody on the network says that name', async () => {
    const { server } = await start({ hosts: ['0.0.0.0'] });
    const question = { address: `http://localhost:${server.port}`, nonce: newNonce() };
    expect(await ask(server, question)).toMatchObject({ status: 200 });
    expect(await ask(server, question, {}, outside)).toMatchObject({ status: 421 });
  });

  it('follows the public address while the server runs', async () => {
    const { server, api } = await start();
    const health = async () => ((await (await api.fetch('/api/health')).json()) as object) ?? {};
    const status = async (address: string) => (await ask(server, { address, nonce: newNonce() })).status;
    expect(await health()).toMatchObject({ publicUrl: null });
    expect(await status(PUBLIC)).toBe(421);

    server.setPublicUrl(`${PUBLIC}/`);
    expect(await health()).toMatchObject({ publicUrl: PUBLIC });
    expect(await status(PUBLIC)).toBe(200);

    server.setPublicUrl('https://next-name.trycloudflare.com');
    expect(await status(PUBLIC)).toBe(421);
    expect(await status('https://next-name.trycloudflare.com')).toBe(200);

    expect(() => server.setPublicUrl('http://example.com')).toThrow(/https/);
    expect(await health()).toMatchObject({ publicUrl: 'https://next-name.trycloudflare.com' });
    server.setPublicUrl(null);
    expect(await health()).toMatchObject({ publicUrl: null });
    expect(await status('https://next-name.trycloudflare.com')).toBe(421);
  });

  it('is asked for in one form only', async () => {
    const { server, api } = await start({ publicUrl: PUBLIC });
    const nonce = newNonce();
    const malformed: unknown[] = [
      {},
      { address: PUBLIC },
      { nonce },
      { address: `${PUBLIC}/`, nonce },
      { address: `${PUBLIC}/app/`, nonce },
      { address: PUBLIC.toUpperCase(), nonce },
      { address: `${PUBLIC}\nx`, nonce },
      { address: 'null', nonce },
      { address: 'ftp://example.com', nonce },
      { address: 5, nonce },
      { address: PUBLIC, nonce: 'short' },
      { address: PUBLIC, nonce: `${nonce}\n` },
      { address: PUBLIC, nonce: 'a'.repeat(87) },
      '[]',
      'not json',
    ];
    for (const body of malformed) {
      expect(await ask(server, body), JSON.stringify(body)).toMatchObject({
        status: 400,
        body: { error: expect.any(String) },
      });
    }
    expect((await api.fetch('/api/identity')).status).toBe(405);
  });

  it('is asked for at most 600 times a minute by one address', async () => {
    const { server } = await start({ publicUrl: PUBLIC });
    const statuses = new Map<number, number>();
    for (let sent = 0; sent < 602; sent += 43) {
      const batch = Array.from({ length: 43 }, () => ask(server, { address: PUBLIC, nonce: newNonce() }));
      for (const { status } of await Promise.all(batch))
        statuses.set(status, (statuses.get(status) ?? 0) + 1);
    }
    expect(statuses).toEqual(
      new Map([
        [200, 600],
        [429, 2],
      ]),
    );
  });

  it('is asked for by the person at this computer as if nobody else had', async () => {
    const { server } = await start({ publicUrl: PUBLIC });
    // Through a tunnel that adds no address, every visitor comes from this computer.
    const visitor = { Host: 'quiet-lake-1234.trycloudflare.com' };
    // What a page of a website can have a visitor's browser send without being let in.
    const page = { 'Content-Type': 'text/plain;charset=UTF-8', Origin: 'https://evil.example' };
    const count = async (headers: Record<string, string>, expected: number): Promise<void> => {
      for (let sent = 0; sent < 602; sent += 43) {
        const batch = Array.from({ length: 43 }, () =>
          ask(server, { address: PUBLIC, nonce: newNonce() }, headers),
        );
        for (const { status } of await Promise.all(batch)) expect([expected, 429]).toContain(status);
      }
    };
    await count(page, 415);
    await count(visitor, 200);
    expect(await ask(server, { address: PUBLIC, nonce: newNonce() }, visitor)).toMatchObject({ status: 429 });
    const address = `http://localhost:${server.port}`;
    expect(await ask(server, { address, nonce: newNonce() })).toMatchObject({ status: 200 });
  });

  it('stays the same over a restart, in a file only its user may read', async () => {
    const dataDir = await tempDir();
    const options = { dataDir, siteDist: null, editorDist: null, publicUrl: PUBLIC };
    const first = await createTandemServer(options);
    const nonce = newNonce();
    const key = ((await ask(first, { address: PUBLIC, nonce })).body as IdentityAnswer).server;
    expect(await serverIdOf(key)).toBe(first.id);
    await first.close();
    if (process.platform !== 'win32') {
      expect((await stat(join(dataDir, 'identity'))).mode & 0o777).toBe(0o600);
    }

    const second = await createTandemServer(options);
    expect(second.id).toBe(first.id);
    expect(((await ask(second, { address: PUBLIC, nonce })).body as IdentityAnswer).server).toBe(key);
    await second.close();

    // Another data directory is another server.
    const other = await createTandemServer({ ...options, dataDir: await tempDir() });
    expect(other.id).not.toBe(first.id);
    await other.close();
  });

  it.skipIf(process.platform === 'win32')(
    'lies in a folder others cannot look into, unless it was there before',
    async () => {
      const root = await tempDir();
      const mode = async (...path: string[]) => (await stat(join(root, ...path))).mode & 0o777;
      const start = async (name: string) =>
        (await createTandemServer({ dataDir: join(root, name), siteDist: null, editorDist: null })).close();
      await start('new');
      expect([await mode('new'), await mode('new', 'projects')]).toEqual([0o700, 0o700]);
      // A group that shares a folder goes on doing so. What the server makes in it is closed.
      await mkdir(join(root, 'ours'));
      await chmod(join(root, 'ours'), 0o775);
      await start('ours');
      expect([await mode('ours'), await mode('ours', 'projects')]).toEqual([0o775, 0o700]);
    },
  );

  it('is one, however many start at the same time', async () => {
    const dataDir = await tempDir();
    const secrets = await Promise.all(Array.from({ length: 30 }, () => loadOrCreateSecret(dataDir)));
    const ids = await Promise.all(
      Array.from({ length: 30 }, async () => (await loadOrCreateIdentity(dataDir)).id),
    );
    expect(new Set(secrets.map((secret) => secret.toString('hex'))).size).toBe(1);
    expect(secrets[0]).toHaveLength(32);
    expect(new Set(ids).size).toBe(1);
    // Nothing is left of the attempts that came too late.
    expect((await readdir(dataDir)).sort()).toEqual(['identity', 'secret']);
  });

  it('is never replaced by a new one because its file cannot be read', async () => {
    const dataDir = await tempDir();
    const options = { dataDir, siteDist: null, editorDist: null };
    const path = join(dataDir, 'identity');
    await writeFile(path, 'nonsense');
    await chmod(path, 0o600);
    await expect(createTandemServer(options)).rejects.toThrow(/identity does not hold the key/);
    expect(await readFile(path, 'utf8')).toBe('nonsense');
    await rm(path);
    await (await createTandemServer(options)).close();
  });
});
