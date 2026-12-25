/**
 * Stand-ins for the tests of an editor that works with other people's servers: a page with its
 * storage and address, and servers that answer at an address and can prove who they are.
 */
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { vi } from 'vitest';
import { identityText } from '@tandem/core';

export class FakeStorage {
  readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
}

export interface FakePage {
  storage: FakeStorage;
  /** What another tab writing `key` looks like from this one. */
  otherTab(key: string, value: string | null): void;
}

/** Stand in for the page an editor runs in. `hosted` is one that has no server of its own. */
export function standInPage(href: string, hosted: boolean): FakePage {
  const storage = new FakeStorage();
  const heard: ((e: { key: string }) => void)[] = [];
  vi.stubEnv('VITE_SERVER_URL', hosted ? 'none' : '');
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('location', new URL(href));
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: (e: { key: string }) => void) =>
      type === 'storage' && heard.push(fn),
  });
  return {
    storage,
    otherTab(key, value) {
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
      for (const fn of heard) fn({ key });
    },
  };
}

/** A key a server signs with, and the id that comes of it. */
export class Identity {
  private readonly key: KeyObject;
  readonly publicKey: string;
  readonly id: string;

  constructor() {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.key = pair.privateKey;
    const spki = pair.publicKey.export({ type: 'spki', format: 'der' });
    this.publicKey = spki.toString('base64url');
    this.id = createHash('sha256').update(spki).digest().subarray(0, 16).toString('base64url');
  }

  answer(address: string, nonce: string): { server: string; signature: string } {
    const signature = sign('sha256', Buffer.from(identityText(address, nonce)), {
      key: this.key,
      dsaEncoding: 'ieee-p1363',
    });
    return { server: this.publicKey, signature: signature.toString('base64url') };
  }
}

export interface Request {
  /** `POST /api/identity`, without what follows a `?`. */
  what: string;
  url: string;
  init: RequestInit;
}

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Answers a request that is not about identity; `undefined` leaves it to the stand-in. */
export type Answer = (request: Request) => Response | Promise<Response> | undefined;

/** The network of a test: who answers at which origin, and every request that was made. */
export class FakeNetwork {
  readonly requests: Request[] = [];
  private readonly there = new Map<string, { identity: Identity | null; answer: Answer }>();

  constructor() {
    vi.stubGlobal('fetch', (input: unknown, init: RequestInit = {}) => this.fetch(String(input), init));
  }

  /** From now on `origin` is answered by the holder of `identity`, or by something that has none. */
  put(origin: string, identity: Identity | null, answer: Answer = () => undefined): void {
    this.there.set(origin, { identity, answer });
  }

  /** From now on nobody answers there. */
  drop(origin: string): void {
    this.there.delete(origin);
  }

  private async fetch(url: string, init: RequestInit): Promise<Response> {
    const path = url.replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '');
    const request = { what: `${init.method ?? 'GET'} ${path}`, url, init };
    this.requests.push(request);
    init.signal?.throwIfAborted();
    const at = this.there.get(url.startsWith('/') ? '' : new URL(url).origin);
    if (!at) throw new TypeError('Failed to fetch');
    const answer = await at.answer(request);
    if (answer) return answer;
    if (at.identity && request.what === 'POST /api/identity') {
      const { address, nonce } = JSON.parse(String(init.body)) as { address: string; nonce: string };
      return json(at.identity.answer(address, nonce));
    }
    if (request.what === 'GET /api/health') return json({ ok: true, name: 'tandem', version: '1' });
    return json({ error: 'not found' }, 404);
  }

  /** What was asked for so far, in order. */
  asked(): string[] {
    return this.requests.map((r) => r.what);
  }

  /** Whether `secret` was in anything that was sent to `origin`. */
  told(origin: string, secret: string): boolean {
    return this.requests.some(
      ({ url, init }) =>
        url.startsWith(origin) && JSON.stringify([url, init.headers, init.body]).includes(secret),
    );
  }
}
