/**
 * The one line people paste to share a project from their own computer, run for real on this system:
 * `share.sh`, or `share.ps1` in Windows PowerShell 5.1, fetched from a copy of the site on this
 * machine. Nothing is opened to the internet (`--tunnel none`) and no browser is started.
 *
 *   pnpm try:share            both ways, one after the other
 *   pnpm try:share here       with the Node.js that is here
 *   pnpm try:share fetched    with none in sight, so that the script gets one
 *
 * What it gets is the Node.js that is here, packed the way nodejs.org does it and offered by this
 * machine, or what TANDEM_NODE_DIST points at. Only with `--from-nodejs-org` does it download the
 * real one, some 50 MB. CI does that, on Linux, macOS and Windows, which is why this is not a test of
 * the suite. Everything is written into a temporary folder, the home folder of the script included.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { startPages } from './pages.ts';
import type { Pages } from './pages.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const WINDOWS = process.platform === 'win32';
const SITE_PORT = Number(process.env.TANDEM_PAGES_PORT ?? 8799);
const SHARE_PORT = SITE_PORT + 1;
const SITE = `http://localhost:${SITE_PORT}/co-video`;
const HERE = `http://localhost:${SHARE_PORT}`;
/** One word each, on Windows as well as elsewhere. */
const OPTIONS = ['--tunnel', 'none', '--no-open', '--yes', '--port', String(SHARE_PORT)];

type Way = 'here' | 'fetched';
/** The two ways people end it: Ctrl+C, and closing the window. */
type End = 'interrupt' | 'close';

// The real name of the folder: Windows has a short one for it as well, and the command lines looked
// through at the end need not have the one we would look for.
const work = mkdtempSync(join(realpathSync.native(tmpdir()), 'tandem-try-'));
const home = join(work, 'home');
/** Where the script gets its Node.js from. `null` is nodejs.org. */
let nodeDist: string | null = null;

function check(holds: boolean, what: string): void {
  if (!holds) throw new Error(`not so: ${what}`);
  console.log(`  ok: ${what}`);
}

async function until(what: string, seconds: number, holds: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + seconds * 1000;
  while (!(await holds())) {
    if (Date.now() > deadline) throw new Error(`waited ${seconds} s in vain: ${what}`);
    await new Promise((done) => setTimeout(done, 200));
  }
  console.log(`  ok: ${what}`);
}

/** The environment of a window somebody has just opened, with or without a Node.js to be found. */
function environment(way: Way): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, TANDEM_HOME: home };
  const drop = (name: string): void => {
    // Windows does not care how a name is written, a copy of its environment does.
    for (const key of Object.keys(env)) if (key.toUpperCase() === name) delete env[key];
  };
  // PowerShell 7, which CI starts everything from, leaves the places of its own modules in there.
  // Windows PowerShell finds those and cannot load them.
  drop('PSMODULEPATH');
  // Not what this machine may be set to, for whatever reason.
  drop('TANDEM_NODE_DIST');
  env.TANDEM_SITE = SITE;
  if (nodeDist) env.TANDEM_NODE_DIST = nodeDist;
  if (!WINDOWS) {
    // In case something takes the usual place instead of TANDEM_HOME.
    env.HOME = join(work, 'user');
    mkdirSync(env.HOME, { recursive: true });
    if (nodeDist && !nodeDist.startsWith('https:')) {
      // Nothing is meant to leave this machine then, and with this nothing with https can.
      drop('HTTPS_PROXY');
      env.https_proxy = 'http://127.0.0.1:9';
    }
  }
  if (WINDOWS && way === 'here') return env;
  drop('PATH');
  const windows = process.env.SystemRoot ?? 'C:\\Windows';
  const plain = WINDOWS
    ? [`${windows}\\System32`, windows, `${windows}\\System32\\WindowsPowerShell\\v1.0`]
    : ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const node = plain.map((dir) => join(dir, WINDOWS ? 'node.exe' : 'node')).find((file) => existsSync(file));
  if (way === 'here') plain.unshift(dirname(process.execPath));
  else if (node) throw new Error(`there is a Node.js at ${node}, so the script would not fetch one`);
  env[WINDOWS ? 'Path' : 'PATH'] = plain.join(WINDOWS ? ';' : ':');
  return env;
}

/** A nodejs.org on this machine, with one version for this system: the one that runs this. */
async function offerNode(): Promise<Pages> {
  if (WINDOWS) {
    throw new Error('on Windows say where Node.js comes from: TANDEM_NODE_DIST, or --from-nodejs-org');
  }
  const name = `node-${process.version}-${process.platform}-${process.arch}`;
  const latest = join(work, 'dist/latest-v24.x');
  mkdirSync(join(work, name, 'bin'), { recursive: true });
  mkdirSync(latest, { recursive: true });
  copyFileSync(process.execPath, join(work, name, 'bin/node'));
  writeFileSync(join(work, name, 'LICENSE'), 'See https://nodejs.org\n');
  execFileSync('tar', ['-cf', join(work, 'node.tar'), '-C', work, name]);
  const archive = gzipSync(readFileSync(join(work, 'node.tar')), { level: 1 });
  writeFileSync(join(latest, `${name}.tar.gz`), archive);
  const sum = createHash('sha256').update(archive).digest('hex');
  writeFileSync(join(latest, 'SHASUMS256.txt'), `${sum}  ${name}.tar.gz\n`);
  return startPages({ dir: join(work, 'dist'), base: '/dist/' });
}

interface Window {
  output(): string;
  ended(): boolean;
  end(how: End): void;
  /** For when it did not end the way it should have. */
  kill(): void;
}

/** A window of its own on Unix is a session of its own: what a key press reaches is the whole of it. */
function openTerminal(line: string, env: NodeJS.ProcessEnv): Window {
  let output = '';
  let ended = false;
  const shell = spawn('sh', ['-c', line], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [shell.stdout, shell.stderr]) stream.on('data', (text) => (output += text));
  shell.on('close', () => (ended = true));
  return {
    output: () => output,
    ended: () => ended,
    end: (how) => void process.kill(-shell.pid!, how === 'close' ? 'SIGHUP' : 'SIGINT'),
    kill: () => void process.kill(-shell.pid!, 'SIGKILL'),
  };
}

/** What Node cannot do on Windows by itself: windows-console.ps1 has it. */
const windowsConsole = (env: NodeJS.ProcessEnv, ...args: string[]): void =>
  void execFileSync(
    'powershell.exe',
    // prettier-ignore
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'windows-console.ps1'), ...args],
    // Its output is not read from a pipe. The window would inherit that, and this would then wait for
    // the window to close. What there is to read is written to a file.
    { env, stdio: ['ignore', 'ignore', 'inherit'] },
  );

function openPowerShell(line: string, env: NodeJS.ProcessEnv): Window {
  const file = join(work, `output-${Date.now()}`);
  writeFileSync(file, '');
  windowsConsole(env, 'open', line, file);
  const read = (name: string): string => (existsSync(name) ? readFileSync(name, 'utf8') : '');
  const pid = Number(read(`${file}.id`));
  if (!pid) throw new Error('the window did not open');
  return {
    output: () => read(file) + read(`${file}.err`),
    ended: () => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    },
    end: (how) => windowsConsole(environment('here'), how, String(pid)),
    kill: () => void execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'inherit' }),
  };
}

const open = WINDOWS ? openPowerShell : openTerminal;

/** Everything that runs from the folder of this try. */
function processesLeft(): string[] {
  const file = join(work, 'processes');
  if (WINDOWS) windowsConsole(environment('here'), 'list', file);
  const list = WINDOWS
    ? readFileSync(file, 'utf8')
    : // `ww`: otherwise the `ps` of macOS cuts lines off, and maybe before the name of the folder.
      execFileSync('ps', ['-axwwo', 'pid=,args='], { encoding: 'utf8' });
  return list.split(/\r?\n/).filter((entry) => entry.includes(home));
}

const health = (): Promise<{ ok?: boolean; create?: string } | null> =>
  fetch(`${HERE}/api/health`).then(
    (answer) => answer.json() as Promise<{ ok?: boolean; create?: string }>,
    () => null,
  );

/** Starts the line, looks at what it started, ends it, looks at what is left. Gives the connect link. */
async function tryOnce(way: Way, how: End): Promise<string> {
  console.log(`\n${way === 'here' ? 'With the Node.js that is here' : 'With no Node.js in sight'}:`);
  const line = WINDOWS
    ? `& ([scriptblock]::Create((irm ${SITE}/share.ps1))) ${OPTIONS.join(' ')}`
    : `curl -fsSL ${SITE}/share.sh | sh -s -- ${OPTIONS.join(' ')}`;
  console.log(`  ${line}`);
  const window = open(line, environment(way));
  let finished = false;
  try {
    await until('it says that it is sharing', way === 'here' ? 60 : 300, () => {
      if (window.ended()) throw new Error('it ended by itself');
      return window.output().includes('Tandem is sharing from this computer.');
    });
    const link = /^http:\S+#\/connect\?\S+$/m.exec(window.output())?.[0] ?? '';
    const words = new URLSearchParams(link.split('?')[1]);
    check(link.startsWith(`${SITE}/app/#/connect?l=${SHARE_PORT}&`), 'the connect link leads to this site');
    const { ok, create } = (await health()) ?? {};
    check(ok === true && create === 'key', 'the server answers, and wants its key for new projects');
    const make = async (key: string): Promise<number> => {
      const answer = await fetch(`${HERE}/api/projects`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: '{"name":"Tried"}',
      });
      return answer.status;
    };
    check((await make('x'.repeat(43))) === 403, 'a wrong key makes no project');
    check((await make(words.get('k') ?? '')) < 300, 'the key of the link does');
    const nodeOfOurs = join(home, 'node', WINDOWS ? 'node.exe' : 'bin/node');
    check(
      existsSync(nodeOfOurs) === (way === 'fetched'),
      `Node.js was ${way === 'here' ? 'not ' : ''}fetched`,
    );
    const lock = join(home, 'data/lock');
    check(existsSync(lock), 'the data is marked as in use');
    // Otherwise "no process is left" below would hold as well where nothing is ever found.
    check(processesLeft().length > 0, 'its process is found');

    window.end(how);
    await until(`it ends by ${how === 'close' ? 'closing the window' : 'Ctrl+C'}`, 20, () => window.ended());
    // On Windows the window can be gone a moment before what ran in it.
    await until('the server is gone', 10, async () => (await health()) === null);
    await until('no process is left', 20, () => processesLeft().length === 0);
    finished = true;
    // A server that was cut off leaves the mark behind. One that has saved everything does not.
    check(!existsSync(lock), 'it was closed in good order');
    return link;
  } catch (err) {
    console.log(`----- what it printed\n${window.output()}\n-----\n${processesLeft().join('\n')}`);
    throw err;
  } finally {
    if (!finished && !window.ended()) window.kill();
  }
}

/**
 * The line as people paste it on Windows, `irm … | iex`, has no options behind it, and without any it
 * would open a way in from the internet. So the script is made to believe that it does not know its
 * site, and goes no further than saying so. That it says so shows that it runs in this form as well.
 */
async function tryAsPasted(): Promise<void> {
  const line = `irm ${SITE}/share.ps1 | iex`;
  console.log(`\nAs people paste it:\n  ${line}`);
  const window = open(line, { ...environment('here'), TANDEM_SITE: '@' });
  try {
    await until('it comes to its end', 60, () => window.ended());
    check(window.output().includes('This copy of the script does not know its site.'), 'it ran');
  } catch (err) {
    console.log(`----- what it printed\n${window.output()}\n-----`);
    throw err;
  } finally {
    if (!window.ended()) window.kill();
  }
}

const words = process.argv.slice(2);
const real = words.includes('--from-nodejs-org');
const [asked] = words.filter((word) => word !== '--from-nodejs-org');
if (asked !== undefined && asked !== 'here' && asked !== 'fetched') {
  throw new Error(`"${asked}" is neither "here" nor "fetched"`);
}

execFileSync(
  process.execPath,
  [join(ROOT, 'scripts/build-hosted.mjs'), '--url', `${SITE}/`, '--out', join(work, 'site')],
  { stdio: 'inherit' },
);
const pages = await startPages({ dir: join(work, 'site'), port: SITE_PORT });
let offered: Pages | null = null;
try {
  if (!real) {
    nodeDist = process.env.TANDEM_NODE_DIST ?? null;
    if (!nodeDist && asked !== 'here') {
      offered = await offerNode();
      nodeDist = `http://localhost:${offered.port}/dist`;
    }
    // With the Node.js that is here none is fetched. Should one be all the same, there is none.
    nodeDist ??= 'http://127.0.0.1:9';
  }
  // On Unix the line below is the pasted one, with the options behind it.
  if (WINDOWS) await tryAsPasted();
  const links: string[] = [];
  if (asked !== 'fetched') links.push(await tryOnce('here', 'interrupt'));
  if (asked !== 'here') links.push(await tryOnce('fetched', 'close'));
  // Projects are tied to the server's key and name: they are the same every time.
  if (links.length === 2) check(links[0] === links[1], 'both times it is the same server, with the same key');
  console.log('\nThe line works on this system.');
} finally {
  await pages.close();
  await offered?.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
