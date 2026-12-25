/** Opening an address in the person's own browser. */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import type { ShareLog } from './log';
import { findProgram, isProgram } from './programs';

/** A program that has not failed after this long has done its work, or is still busy with it. */
const PATIENCE_MS = 3000;

/** The program that opens an address with whatever browser is set as the usual one. */
export function browserOpener(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): { file: string; args: string[] } | null {
  if (platform === 'darwin') {
    return isProgram('/usr/bin/open') ? { file: '/usr/bin/open', args: [] } : null;
  }
  if (platform === 'win32') {
    // Not `start`, which belongs to the command line and reads the address as part of it.
    const file = join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe');
    return isProgram(file) ? { file, args: ['url.dll,FileProtocolHandler'] } : null;
  }
  // Without a screen xdg-open falls back to a browser in the terminal, on top of what we wrote.
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return null;
  const file = findProgram('xdg-open', { env, platform });
  return file ? { file, args: [] } : null;
}

/** Open `url`. Resolves to whether that seems to have worked. */
export function openBrowser(
  url: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  log: ShareLog,
): Promise<boolean> {
  const opener = browserOpener(env, platform);
  if (!opener) return Promise.resolve(false);
  return new Promise<boolean>((done) => {
    const child = spawn(opener.file, [...opener.args, url], {
      env,
      stdio: 'ignore',
      // A process group of its own. The browser may be started right from it, and closing this
      // window or pressing Ctrl+C in it must not close the browser. Windows has no such groups,
      // and would open a window for it.
      detached: platform !== 'win32',
    });
    const patience = setTimeout(() => done(true), PATIENCE_MS);
    const finish = (worked: boolean, how: string): void => {
      clearTimeout(patience);
      if (!worked) log.write(`${opener.file} ${how}`);
      done(worked);
    };
    child.on('error', (err) => finish(false, `could not be started: ${err.message}`));
    child.on('exit', (code) => finish(code === 0, `ended with ${code}`));
    child.unref();
  }).catch((err: unknown) => {
    // Some of what can go wrong is not reported by an event, but thrown.
    log.write(`${opener.file} could not be started:`, err);
    return false;
  });
}
