/**
 * The key pair that makes this server the same one wherever it is reached (`POST /api/identity`).
 *
 * The address of a server that shares from somebody's computer changes with every start, and
 * whoever holds the old address next can answer there. So a client is not to go by the address: it
 * has the server sign what it asked, and knows it by its public key.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { join } from 'node:path';
import { identityText } from '@tandem/core';
import type { IdentityAnswer } from '@tandem/core';
import { loadOrCreatePrivateFile } from './auth';
import { readFileIfExists } from './util';

const CURVE = 'prime256v1'; // OpenSSL's name for P-256, the curve every browser can check

export class ServerIdentity {
  /** The public key as clients get it: SPKI, base64url. */
  readonly publicKey: string;
  /** What `serverIdOf` in `@tandem/core` makes of the public key, worked out without waiting. */
  readonly id: string;

  constructor(private readonly privateKey: KeyObject) {
    const spki = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
    this.publicKey = spki.toString('base64url');
    this.id = createHash('sha256').update(spki).digest().subarray(0, 16).toString('base64url');
  }

  answer(address: string, nonce: string): IdentityAnswer {
    const signature = sign('sha256', Buffer.from(identityText(address, nonce), 'utf8'), {
      key: this.privateKey,
      dsaEncoding: 'ieee-p1363', // the form WebCrypto reads; Node writes DER by itself
    });
    return { server: this.publicKey, signature: signature.toString('base64url') };
  }
}

/** Read the server's private key (`<dataDir>/identity`), making one on the first start. */
export async function loadOrCreateIdentity(dataDir: string): Promise<ServerIdentity> {
  const path = join(dataDir, 'identity');
  const pem = await loadOrCreatePrivateFile(path, () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: CURVE });
    return Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' }));
  });
  let key: KeyObject | null = null;
  try {
    key = createPrivateKey(pem);
  } catch {
    // Said below, in words that name the file.
  }
  // Another key would make this another server for everyone who has a project here, so a file that
  // cannot be read is not quietly replaced.
  if (key?.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== CURVE) {
    throw new Error(`${path} does not hold the key this server is known by; put it back from a backup`);
  }
  return new ServerIdentity(key);
}

/** The id of the server a data directory belongs to, or `null` when it holds no key that can be read. */
export async function serverIdIn(dataDir: string): Promise<string | null> {
  const pem = await readFileIfExists(join(dataDir, 'identity'));
  try {
    return pem && new ServerIdentity(createPrivateKey(pem)).id;
  } catch {
    return null;
  }
}
