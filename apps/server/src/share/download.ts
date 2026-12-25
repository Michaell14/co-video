/**
 * Getting cloudflared from Cloudflare's releases on GitHub.
 *
 * One request tells the name, the address and the SHA-256 of the file, so the three belong
 * together even while a new release is being published. Nothing is kept that does not match, and
 * nothing is at its place before it is whole: it arrives under another name and is renamed.
 */
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { chmod, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { ShareLog } from './log';

const REPOSITORY = 'cloudflare/cloudflared';
const LATEST = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const DOWNLOADS = `https://github.com/${REPOSITORY}/releases`;
const ANSWER_MS = 20_000;
/** A download that brings nothing for this long is given up. How long it takes in all is not limited. */
const STALL_MS = 30_000;
/** Several times what any of the files weighs. */
const MAX_BYTES = 300 * 1024 * 1024;

/**
 * The file of a release that runs on this kind of computer, or `null` when there is none.
 * Cloudflare has none for Windows on ARM; the one for Intel runs there as well.
 */
export function cloudflaredAsset(platform: string, arch: string): string | null {
  const assets: Record<string, string> = {
    'darwin arm64': 'cloudflared-darwin-arm64.tgz',
    'darwin x64': 'cloudflared-darwin-amd64.tgz',
    'win32 x64': 'cloudflared-windows-amd64.exe',
    'win32 arm64': 'cloudflared-windows-amd64.exe',
    'linux x64': 'cloudflared-linux-amd64',
    'linux arm64': 'cloudflared-linux-arm64',
    'linux arm': 'cloudflared-linux-arm',
  };
  return assets[`${platform} ${arch}`] ?? null;
}

/** The file that arrived is not the one that was published. */
export class WrongFileError extends Error {}

interface Source {
  url: string;
  /** SHA-256 in hex, or `null` when nobody told us. */
  sha256: string | null;
}

/** Where the newest release has `asset`, and what it must hash to. */
async function newest(asset: string, log: ShareLog): Promise<Source> {
  try {
    const res = await fetch(LATEST, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'tandem-share' },
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const release = (await res.json()) as { assets?: unknown };
    const assets = Array.isArray(release.assets) ? (release.assets as unknown[]) : [];
    for (const entry of assets) {
      const { name, browser_download_url: url, digest } = (entry ?? {}) as Record<string, unknown>;
      if (name !== asset || typeof url !== 'string' || !url.startsWith(`${DOWNLOADS}/download/`)) continue;
      const sha256 = typeof digest === 'string' ? /^sha256:([0-9a-f]{64})$/i.exec(digest)?.[1] : undefined;
      return { url, sha256: sha256?.toLowerCase() ?? null };
    }
    throw new Error(`the newest release does not name ${asset}`);
  } catch (err) {
    // GitHub answers 60 such requests an hour from one address, which an office uses up quickly.
    // The file itself can be had without asking, by a name that always leads to the newest one.
    log.write(`could not ask GitHub about the newest cloudflared: ${String(err)}`);
    return { url: `${DOWNLOADS}/latest/download/${asset}`, sha256: null };
  }
}

/** Fetch `url` into the file `to`. Returns the SHA-256 of what arrived. */
async function fetchInto(url: string, to: string, onProgress: (share: number) => void): Promise<string> {
  const stalled = new AbortController();
  const timer = setTimeout(() => stalled.abort(new Error('the download stood still')), STALL_MS);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'tandem-share' }, signal: stalled.signal });
    if (!res.ok || !res.body) throw new Error(`status ${res.status}`);
    // GitHub passes a download on to another host. Wherever that is, it has to be encrypted.
    if (!res.url.startsWith('https://')) throw new Error('the download led to an address without https');
    const size = Number(res.headers.get('content-length')) || 0;
    const hash = createHash('sha256');
    const file = await open(to, 'w', 0o600);
    try {
      let got = 0;
      for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
        timer.refresh();
        got += chunk.length;
        if (got > MAX_BYTES) throw new Error('the download does not end');
        hash.update(chunk);
        await file.writeFile(chunk);
        if (size > 0) onProgress(got / size);
      }
    } finally {
      await file.close();
    }
    return hash.digest('hex');
  } finally {
    clearTimeout(timer);
  }
}

/** The file `name` out of a tar archive, or `null`. Enough for an archive with one file in it. */
export function fileFromTar(archive: Buffer, name: string): Buffer | null {
  const text = (at: number, length: number): string =>
    archive.toString('latin1', at, at + length).replace(/\0.*$/s, '');
  for (let at = 0; at + 512 <= archive.length && archive[at] !== 0;) {
    const size = parseInt(text(at + 124, 12).trim() || '0', 8);
    if (!Number.isSafeInteger(size) || size < 0) return null;
    const type = text(at + 156, 1);
    const start = at + 512;
    if ((type === '0' || type === '') && text(at, 100).replace(/^\.\//, '') === name) {
      return start + size <= archive.length ? archive.subarray(start, start + size) : null;
    }
    at = start + Math.ceil(size / 512) * 512;
  }
  return null;
}

/**
 * Download the newest cloudflared to `path`. Resolves to whether it could be checked against the
 * release. Rejects with a `WrongFileError` when it was checked and is not the published one; then,
 * and after any other failure, what was at `path` before is still there.
 */
export async function downloadCloudflared(
  path: string,
  asset: string,
  log: ShareLog,
  onProgress: (share: number) => void = () => undefined,
): Promise<boolean> {
  const folder = dirname(path);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const part = join(folder, `cloudflared.${process.pid}.part`);
  const removePart = (): void => rmSync(part, { force: true });
  process.on('exit', removePart); // the window may be closed while it is on its way
  try {
    const source = await newest(asset, log);
    log.write(`downloading ${source.url}`);
    const sha256 = await fetchInto(source.url, part, onProgress);
    if (source.sha256 !== null && sha256 !== source.sha256) {
      throw new WrongFileError(`${asset} has the SHA-256 ${sha256}, and ${source.sha256} was published`);
    }
    if (asset.endsWith('.tgz')) {
      const program = fileFromTar(
        gunzipSync(await readFile(part), { maxOutputLength: MAX_BYTES }),
        'cloudflared',
      );
      if (!program) throw new Error(`there is no program in ${asset}`);
      await writeFile(part, program);
    }
    if ((await stat(part)).size === 0) throw new Error(`${asset} is empty`);
    await chmod(part, 0o755);
    await rename(part, path);
    log.write(`cloudflared is at ${path}, SHA-256 of the download ${sha256}`);
    return source.sha256 !== null;
  } finally {
    process.off('exit', removePart);
    await rm(part, { force: true });
  }
}
