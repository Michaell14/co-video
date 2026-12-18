const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** URL-safe random id. 12 chars ≈ 71 bits, plenty for per-project uniqueness. */
export function newId(size = 12): string {
  const bytes = new Uint8Array(size);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < size; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

/** MurmurHash3 (the 32-bit one) over the UTF-16 code units of `text`, as an unsigned number. */
function hash32(text: string, seed: number): number {
  let h = seed | 0;
  for (let i = 0; i < text.length; i++) {
    let k = Math.imul(text.charCodeAt(i), 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    h ^= Math.imul(k, 0x1b873593);
    h = (h << 13) | (h >>> 19);
    h = (Math.imul(h, 5) + 0xe6546b64) | 0;
  }
  h ^= text.length;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * The id that belongs to the pair (`a`, `b`): the same for the same two strings in the same order
 * on every machine and in every version, and as good as random for any other pair. It has the
 * alphabet and the length of an id from `newId`.
 *
 * It is for what two people can make at the same moment out of the same things, neither knowing
 * of the other: both arrive at the same id, and the document ends up with one entry, not two.
 *
 * The pair is hashed four times with different seeds, and each hash gives three characters, so an
 * id carries the same 71 bits as a random one. Among a million ids of a project, derived or random,
 * the odds that any two are the same are about 1 in 6 billion (n² / 2 out of 62¹²).
 */
export function derivedId(a: string, b: string): string {
  // The length of `a` goes in with the text, so that ('ab', 'c') and ('a', 'bc') are different pairs.
  const text = `${a.length}:${a}${b}`;
  let out = '';
  for (let seed = 1; seed <= 4; seed++) {
    let h = hash32(text, Math.imul(seed, 0x9e3779b1));
    for (let i = 0; i < 3; i++) {
      out += ALPHABET[h % ALPHABET.length];
      h = Math.floor(h / ALPHABET.length);
    }
  }
  return out;
}

/** Longer id used for projects (they double as capability-ish URLs). */
export const newProjectId = (): string => newId(20);
