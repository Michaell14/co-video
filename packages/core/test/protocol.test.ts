import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  checkIdentity,
  identityText,
  isCreateKey,
  isNonce,
  isServerId,
  newNonce,
  readServerHealth,
  serverIdOf,
  serverOrigin,
} from '../src/index';
import type { IdentityAnswer } from '../src/index';

const ADDRESS = 'https://quiet-lake-1234.trycloudflare.com';

/** A server's side of the exchange, made with Node's own crypto as the server makes it. */
function makeServer(namedCurve = 'P-256') {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  return {
    id: createHash('sha256').update(spki).digest().subarray(0, 16).toString('base64url'),
    answer: (address: string, nonce: string): IdentityAnswer => ({
      server: spki.toString('base64url'),
      signature: sign('sha256', Buffer.from(identityText(address, nonce)), {
        key: privateKey,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64url'),
    }),
  };
}

describe('the identity of a server', () => {
  it('is the first 16 bytes of the SHA-256 of its public key', async () => {
    const server = makeServer();
    const id = await serverIdOf(server.answer(ADDRESS, newNonce()).server);
    expect(id).toBe(server.id);
    expect(isServerId(id)).toBe(true);
    expect(id).toHaveLength(22);
    expect(await serverIdOf('not base64url!')).toBeNull();
    expect(await serverIdOf('')).toBeNull();
  });

  it('is told by an answer that fits the address and the nonce, and by no other', async () => {
    const server = makeServer();
    const nonce = newNonce();
    const answer = server.answer(ADDRESS, nonce);
    expect(await checkIdentity(answer, ADDRESS, nonce)).toBe(server.id);

    expect(await checkIdentity(answer, 'https://other.trycloudflare.com', nonce)).toBeNull();
    expect(await checkIdentity(answer, ADDRESS, newNonce())).toBeNull();
    // Another server's key with this server's signature.
    const stranger = makeServer().answer(ADDRESS, nonce);
    expect(
      await checkIdentity({ server: stranger.server, signature: answer.signature }, ADDRESS, nonce),
    ).toBeNull();
  });

  it('takes nothing for an answer that is not one', async () => {
    const nonce = newNonce();
    const good = makeServer().answer(ADDRESS, nonce);
    const bad: unknown[] = [
      null,
      undefined,
      'text',
      {},
      { ...good, server: 1 },
      { ...good, signature: undefined },
      { ...good, server: '' },
      { ...good, server: 'AAAA' },
      { ...good, signature: '' },
      { ...good, signature: `${good.signature}=` },
      { ...good, server: good.server.repeat(3) },
      makeServer('P-384').answer(ADDRESS, nonce),
    ];
    for (const answer of bad) expect(await checkIdentity(answer, ADDRESS, nonce)).toBeNull();
  });

  it('makes a new nonce every time, of the shape the server takes', () => {
    const nonces = new Set(Array.from({ length: 50 }, newNonce));
    expect(nonces.size).toBe(50);
    for (const nonce of nonces) expect(isNonce(nonce)).toBe(true);
    for (const nonce of ['', 'a'.repeat(21), 'a'.repeat(87), `${'a'.repeat(30)}\n`, 'ä'.repeat(30), 5]) {
      expect(isNonce(nonce)).toBe(false);
    }
  });
});

describe('the address of a server', () => {
  it('is an https origin, or http on localhost, in the one spelling browsers use', () => {
    expect(serverOrigin(ADDRESS)).toBe(ADDRESS);
    expect(serverOrigin(`${ADDRESS}/`)).toBe(ADDRESS);
    expect(serverOrigin('https://Example.COM:443')).toBe('https://example.com');
    expect(serverOrigin('https://localhost:8443')).toBe('https://localhost:8443');
    expect(serverOrigin('http://localhost:8788')).toBe('http://localhost:8788');
    expect(serverOrigin('http://localhost')).toBe('http://localhost');
  });

  it('is nothing else', () => {
    const others: unknown[] = [
      'http://example.com',
      'http://127.0.0.1:8788',
      'http://[::1]:8788',
      'http://localhost.example.com',
      'ws://localhost:8788',
      'file:///tmp',
      'javascript:alert(1)',
      'https://example.com/path',
      'https://example.com/?a=1',
      'https://example.com/#x',
      'https://user:word@example.com',
      `https://${'a'.repeat(300)}.example.com`,
      'example.com',
      '',
      null,
      undefined,
      7,
    ];
    for (const other of others) expect(serverOrigin(other)).toBeNull();
  });
});

describe('the health of a server', () => {
  it('is read as it is written', () => {
    const health = { ok: true, name: 'tandem', version: '1.2.3', publicUrl: ADDRESS, create: 'key' };
    expect(readServerHealth(health)).toEqual(health);
    expect(readServerHealth({ ...health, publicUrl: null, create: 'closed' })).toMatchObject({
      publicUrl: null,
      create: 'closed',
    });
  });

  it('of a server that knows nothing of create keys lets everyone make projects', () => {
    const plain = { publicUrl: null, create: 'open' };
    expect(readServerHealth({ ok: true, name: 'tandem', version: '0.1.0' })).toMatchObject(plain);
    expect(readServerHealth({ ok: true })).toMatchObject(plain);
    expect(readServerHealth({ ok: true, publicUrl: 'http://example.com', create: 'whatever' })).toMatchObject(
      plain,
    );
  });

  it('is not read into an answer that is something else', () => {
    for (const body of [null, undefined, 'ok', 1, {}, { ok: false }, { error: 'not found' }]) {
      expect(readServerHealth(body)).toBeNull();
    }
  });
});

it('a create key is 32 to 200 characters of base64url', () => {
  expect(isCreateKey('a'.repeat(32))).toBe(true);
  expect(isCreateKey('A-_9'.repeat(50))).toBe(true);
  for (const key of [
    '',
    'a'.repeat(31),
    'a'.repeat(201),
    `${'a'.repeat(40)} `,
    `${'a'.repeat(40)}\n`,
    null,
  ]) {
    expect(isCreateKey(key)).toBe(false);
  }
});
