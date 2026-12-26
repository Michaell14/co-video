/** Finding programs on this computer. */
import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';

/**
 * Whether there is a program at `path`. A folder of that name is none, and neither is a file that
 * may not be run; Windows has no such permission and goes by the name.
 */
export function isProgram(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The full path of the program `name`, looked for in the folders of `PATH` and then at `others`.
 *
 * Looked for by us because Windows, left to it, begins with the current folder: a file named
 * cloudflared.exe among somebody's downloads would be run in place of the real one. For the same
 * reason folders that are not absolute are passed over on every system.
 */
export function findProgram(
  name: string,
  {
    env = process.env,
    platform = process.platform,
    others = [],
  }: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; others?: readonly string[] } = {},
): string | null {
  const windows = platform === 'win32';
  const paths = windows ? win32 : posix;
  const file = windows ? `${name}.exe` : name;
  const folders = (env.PATH ?? env.Path ?? '')
    .split(paths.delimiter)
    // Windows lets a folder stand in quotation marks.
    .map((folder) => (windows ? folder.replace(/^"(.*)"$/, '$1') : folder))
    .filter((folder) => paths.isAbsolute(folder));
  const found = [...folders.map((folder) => paths.join(folder, file)), ...others].find(isProgram);
  return found ?? null;
}

/** Long enough for any program to say its version. One that takes longer has at least started. */
const SAYS_VERSION_MS = 10_000;

/** Whether a program is one for this computer: it says its version when it is asked. */
export function runsHere(file: string): Promise<boolean> {
  return new Promise((resolve) => {
    // Refused with an exception or by an event, or handed to a shell that makes nothing of it.
    try {
      const child = spawn(file, ['--version'], { stdio: 'ignore', windowsHide: true });
      const patience = setTimeout(() => {
        child.kill('SIGKILL');
        resolve(true);
      }, SAYS_VERSION_MS);
      const done = (runs: boolean): void => {
        clearTimeout(patience);
        resolve(runs);
      };
      child.on('error', () => done(false));
      child.on('exit', (code) => done(code === 0));
    } catch {
      resolve(false);
    }
  });
}
