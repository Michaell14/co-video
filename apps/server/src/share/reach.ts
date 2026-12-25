/** Asking an address on the internet whether it leads to our own server. */
import { Resolver } from 'node:dns/promises';
import { lookup as systemLookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect } from 'node:net';
import type { LookupFunction } from 'node:net';
import { checkIdentity, newNonce } from '@tandem/core';
import { errorCode } from '../util';

const ANSWER_MS = 10_000;
const MAX_ANSWER_BYTES = 64 * 1024;

/** What is needed of a resolver: the addresses of a name, by either kind. */
interface NameResolver {
  resolve4(name: string): Promise<string[]>;
  resolve6(name: string): Promise<string[]>;
}

/**
 * Looks a name up at Cloudflare's public resolver, and with the system's only where that one does
 * not answer (some networks let no other in).
 *
 * A quick tunnel's name is made while it starts. A computer that asks for it a moment too early is
 * told that there is no such name, and remembers that for minutes, in the browser of the person
 * who wants to go on as well. A resolver of our own remembers nothing, so "not found" is only
 * "not yet", and the system is not asked in that case.
 */
export function freshLookup(resolver: NameResolver = ownResolver()): LookupFunction {
  return (hostname, options, callback) => {
    void Promise.allSettled([resolver.resolve4(hostname), resolver.resolve6(hostname)]).then((answers) => {
      const addresses = answers.flatMap((answer, i) =>
        answer.status === 'fulfilled'
          ? answer.value.map((address) => ({ address, family: i === 0 ? 4 : 6 }))
          : [],
      );
      if (addresses.length > 0) {
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
        return;
      }
      const reasons = answers.flatMap((answer) =>
        answer.status === 'rejected' ? [answer.reason as NodeJS.ErrnoException] : [],
      );
      const notYet = reasons.find((reason) => ['ENOTFOUND', 'ENODATA'].includes(errorCode(reason) ?? ''));
      if (notYet) callback(notYet, []);
      else systemLookup(hostname, options, callback);
    });
  };
}

function ownResolver(): Resolver {
  const resolver = new Resolver({ timeout: 2000, tries: 1 });
  resolver.setServers(['1.1.1.1', '1.0.0.1']);
  return resolver;
}

/** POST a JSON body and read a JSON answer, or `null` for anything that goes wrong. */
function postJson(url: string, body: unknown, lookup: LookupFunction | undefined): Promise<unknown> {
  return new Promise((done) => {
    const payload = JSON.stringify(body);
    const send = url.startsWith('https:') ? httpsRequest : httpRequest;
    const req = send(
      url,
      {
        method: 'POST',
        // A connection of its own each time: one that is kept says nothing about the next visitor.
        agent: false,
        lookup,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          text += chunk;
          if (text.length > MAX_ANSWER_BYTES) req.destroy(new Error('the answer is too long'));
        });
        res.on('error', () => done(null));
        res.on('end', () => {
          try {
            done(res.statusCode === 200 ? JSON.parse(text) : null);
          } catch {
            done(null);
          }
        });
      },
    );
    const deadline = setTimeout(() => req.destroy(new Error('no answer in time')), ANSWER_MS);
    req.on('close', () => clearTimeout(deadline));
    req.on('error', () => done(null));
    req.end(payload);
  });
}

/**
 * Whether the server with the id `serverId` answers at `address`. It has to sign for that address
 * (`POST /api/identity`), so neither the error page of a tunnel that is gone nor another Tandem is
 * taken for it.
 */
export async function leadsTo(address: string, serverId: string, lookup?: LookupFunction): Promise<boolean> {
  const nonce = newNonce();
  const answer = await postJson(`${address}/api/identity`, { address, nonce }, lookup);
  return (await checkIdentity(answer, address, nonce)) === serverId;
}

/** Hosts that are always there, by number, so that asking for them needs no names. */
export const LANDMARKS = ['1.1.1.1', '8.8.8.8', '9.9.9.9', '2606:4700:4700::1111'];

/** Whether this computer is on the internet at all. */
export async function isOnline(hosts: readonly string[] = LANDMARKS, port = 443): Promise<boolean> {
  const answers = hosts.map(
    (host) =>
      new Promise<void>((resolve, reject) => {
        const socket = connect({ host, port, timeout: 4000 });
        socket.once('connect', () => {
          resolve();
          socket.destroy();
        });
        socket.once('timeout', () => socket.destroy(new Error('no answer in time')));
        socket.once('error', reject);
      }),
  );
  return Promise.any(answers).then(
    () => true,
    () => false,
  );
}
