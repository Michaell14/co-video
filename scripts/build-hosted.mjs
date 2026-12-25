#!/usr/bin/env node
/**
 * Builds the free site as one folder that any plain file host can serve, GitHub Pages first of all:
 *
 *   index.html, assets/   the website
 *   app/                  the editor, without a collaboration server of its own
 *   share.sh, share.ps1   the one line that shares a project from somebody's own computer
 *   share.mjs             the program those two fetch and run, and its notices beside it
 *   404.html              what the host answers for an address that is not there
 *
 *   pnpm build:hosted --url https://michaell14.github.io/co-video/ [--out dist-hosted]
 *
 * `--url` is where the folder will be reached. It is built into the pages and into the scripts, so
 * a folder built for one address does not work at another.
 */
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildShare } from '../apps/server/build.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'pnpm build:hosted --url https://<name>.github.io/<repository>/ [--out dist-hosted]';

class Problem extends Error {}

/** Ctrl+C, a closed terminal, and what a machine that is shut down sends. */
const stop = new AbortController();
for (const signal of ['SIGINT', 'SIGHUP', 'SIGTERM']) {
  process.on(signal, () => stop.abort(new Problem('Stopped.')));
}

/**
 * The address with its slash at the end, or a reason why it will not do. It ends up inside a shell
 * script, a PowerShell script and HTML, so nothing that means something there is let in.
 */
function readUrl(text) {
  if (!text) throw new Problem(`Say where the site will be reached:\n  ${USAGE}`);
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Problem(`"${text}" is not a web address.\n  ${USAGE}`);
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  // The editor stores and checks things with functions a browser only offers on a secure page.
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Problem(
      `The address has to begin with https://, and "${text}" does not. For GitHub Pages with a domain of your own: ` +
        'Settings, Pages, Enforce HTTPS.',
    );
  }
  // A host is not plain by itself: `new URL` lets quotation marks and dollar signs through in it.
  const plain = /^[a-z0-9.-]+$/.test(url.hostname) && /^[A-Za-z0-9._~/-]*$/.test(url.pathname);
  if (!plain || url.search || url.hash || url.username || url.password) {
    throw new Problem(`"${text}" has more in it than a host and a plain path.`);
  }
  return new URL(url.pathname.replace(/\/*$/, '/'), url.origin);
}

/** The build takes the place of what is in its folder, so that has to be nothing, or an earlier build. */
function checkFolder(out) {
  if (!existsSync(out)) return;
  if (!statSync(out).isDirectory()) throw new Problem(`${out} is a file. Choose a folder with --out.`);
  if (readdirSync(out).length === 0) return;
  if (existsSync(join(out, '.nojekyll')) && existsSync(join(out, 'share.mjs'))) return;
  throw new Problem(`${out} has other files in it. Choose an empty folder with --out.`);
}

/** Vite's own command, run by this Node: no shell and no `.cmd` file, so it is the same on Windows. */
async function vite(app, out, env) {
  const cwd = join(ROOT, 'apps', app);
  // What a developer has set for a dev server must not end up in a public site.
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith('VITE_'));
  const args = ['build', '--outDir', out, '--emptyOutDir', '--logLevel', 'warn'];
  stop.signal.throwIfAborted();
  const run = spawn(process.execPath, [join(cwd, 'node_modules/vite/bin/vite.js'), ...args], {
    cwd,
    stdio: 'inherit',
    env: { ...Object.fromEntries(inherited), NODE_ENV: 'production', ...env },
  });
  const end = () => run.kill();
  stop.signal.addEventListener('abort', end);
  // Not before it is gone: until then it may write into the folder that is removed when this ends.
  const code = await new Promise((done, failed) => run.on('error', failed).on('close', done));
  stop.signal.removeEventListener('abort', end);
  stop.signal.throwIfAborted();
  if (code !== 0) throw new Problem(`The build of apps/${app} failed.`);
}

/** The program of the one line, with the address of this site's editor built in. */
async function bundleShare(out, site) {
  // It is copied to other people's computers by itself, so the notices of what is compiled into it
  // are at its beginning as well as beside it. It is not minified: whoever runs it can read it.
  const notice = readFileSync(join(ROOT, 'apps/server/THIRD_PARTY_NOTICES.txt'), 'utf8');
  await buildShare({ outfile: join(out, 'share.mjs'), hostedEditor: new URL('app/', site).href, notice });
  writeFileSync(join(out, 'share.THIRD_PARTY_NOTICES.txt'), notice);
}

/** The two scripts, with the address of this site filled in. */
function copyScripts(out, site) {
  const address = site.href.replace(/\/$/, '');
  for (const name of ['share.sh', 'share.ps1']) {
    // A checkout on Windows may have given the file line ends that no Unix shell reads.
    const text = readFileSync(join(ROOT, 'scripts', name), 'utf8')
      .replace(/\r\n/g, '\n')
      .replaceAll('@TANDEM_SITE@', address);
    // Windows PowerShell reads what a server sends without a character set as Latin-1.
    if (/[^\n\t\x20-\x7e]/.test(text)) throw new Problem(`scripts/${name} has characters outside ASCII.`);
    if (/@TANDEM_\w+@/.test(text)) throw new Problem(`scripts/${name} has a placeholder nothing fills in.`);
    if (!text.includes(address)) throw new Problem(`scripts/${name} does not name the site.`);
    writeFileSync(join(out, name), text);
  }
}

async function main() {
  // `pnpm build:hosted -- --url …` hands the two dashes on as well.
  const args = process.argv.slice(process.argv[2] === '--' ? 3 : 2);
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        url: { type: 'string' },
        out: { type: 'string', default: 'dist-hosted' },
        help: { type: 'boolean' },
      },
    }));
  } catch (err) {
    throw new Problem(`${err.message}\n  ${USAGE}`);
  }
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const site = readUrl(values.url);
  const out = resolve(values.out);
  checkFolder(out);
  // Made next to its place and moved there when it is whole: a build that fails leaves the last one.
  // In a folder with a name nothing else has, since whatever is in it is removed at the end.
  mkdirSync(dirname(out), { recursive: true });
  const work = mkdtempSync(`${out}.new-`);
  try {
    const made = join(work, 'site');
    await vite('site', made, { VITE_SHARE_SITE: site.href });
    await vite('editor', join(made, 'app'), {
      TANDEM_BASE: new URL('app/', site).pathname,
      VITE_SERVER_URL: 'none',
      VITE_SHARE_SITE: site.href,
    });
    await bundleShare(made, site);
    copyScripts(made, site);
    // Without it a site that is published from a branch goes through Jekyll, which drops files.
    writeFileSync(join(made, '.nojekyll'), '');
    stop.signal.throwIfAborted();
    rmSync(out, { recursive: true, force: true });
    renameSync(made, out);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  console.log(`The site for ${site.href} is in ${out}`);
}

main().catch((err) => {
  console.error(err instanceof Problem ? err.message : err);
  process.exitCode = 1;
});
