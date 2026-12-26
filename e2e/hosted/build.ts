/** Where the hosted tests find the site, and the build of it, made once before the first of them. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeCertificate, type Certificate } from './pages';

/**
 * Not `localhost` itself: the editor takes a page from there for the visitor's own, and the people
 * this build is for never open it there. Every browser finds a name that ends in `.localhost` on
 * this computer, with no name server and past a proxy.
 */
export const HOST = 'pages.localhost';
export const PORT = Number(process.env.TANDEM_PAGES_PORT ?? 8799);
export const SITE = `https://${HOST}:${PORT}/co-video/`;
/** Where Cloudflare is for the browsers of a run: every address of a quick tunnel leads here. */
export const TUNNELS_PORT = PORT + 2;

/**
 * The certificate of the run, for the site and for anything else a test serves over https. The
 * configuration file asks for it before a browser is started, once in the runner and again in every
 * worker, and a worker inherits the runner's environment: so a run has one.
 */
export function certificate(): Certificate {
  process.env.TANDEM_PAGES_CERTIFICATE ??= JSON.stringify(
    makeCertificate([HOST, 'localhost', '*.trycloudflare.com']),
  );
  return JSON.parse(process.env.TANDEM_PAGES_CERTIFICATE) as Certificate;
}

/** The folder with the build. Set by the run itself, or by whoever wants another one tested. */
export const builtSite = (): string => {
  const dir = process.env.TANDEM_HOSTED_DIST;
  if (!dir) throw new Error('no build: run the hosted tests with playwright.hosted.config.ts');
  return resolve(dir);
};

/** Playwright's global setup. What it returns runs after the last test. */
export default function build(): void | (() => void) {
  if (process.env.TANDEM_HOSTED_DIST) return;
  const dir = mkdtempSync(join(tmpdir(), 'tandem-hosted-'));
  const remove = (): void => rmSync(dir, { recursive: true, force: true });
  try {
    const script = resolve(import.meta.dirname, '../../scripts/build-hosted.mjs');
    execFileSync(process.execPath, [script, '--url', SITE, '--out', join(dir, 'site')], { stdio: 'inherit' });
  } catch (err) {
    remove();
    throw err;
  }
  // The workers are started after this and inherit it.
  process.env.TANDEM_HOSTED_DIST = join(dir, 'site');
  return remove;
}
