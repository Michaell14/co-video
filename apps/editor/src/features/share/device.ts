/** What kind of device and browser this page is open in, for the screens that depend on it. */

/**
 * A phone: a finger for a pointer, and a screen that no editor fits on. A tablet is not one, nor is
 * a small window on a computer.
 */
export const isPhone = (): boolean =>
  typeof matchMedia === 'function' &&
  matchMedia('(pointer: coarse)').matches &&
  Math.min(screen.width, screen.height) < 600;

export type BrowserKind = 'chromium' | 'firefox' | 'safari' | 'other';

/**
 * Which browser this is, by what it is built on: Edge, Brave and the like are Chromium, and every
 * browser on an iPhone is Safari under another name.
 */
export function browserHere(): { kind: BrowserKind; version: number | null } {
  const { userAgent } = navigator;
  const chromium = /\b(?:Headless)?Chrom(?:e|ium)\/(\d+)/.exec(userAgent);
  if (chromium) return { kind: 'chromium', version: Number(chromium[1]) };
  const firefox = /\bFirefox\/(\d+)/.exec(userAgent);
  if (firefox) return { kind: 'firefox', version: Number(firefox[1]) };
  return { kind: /\bAppleWebKit\//.test(userAgent) ? 'safari' : 'other', version: null };
}

/**
 * What the browser calls the setting that lets a website reach programs on this computer. Chrome
 * has given it another name since it began to ask.
 */
export function localSetting(): string {
  const { kind, version } = browserHere();
  if (kind === 'firefox') return 'Device apps and services';
  return version !== null && version < 145 ? 'Local network access' : 'Apps on device';
}

/**
 * Whether the browser has everything that editing takes: decoding and encoding video, drawing it,
 * and writing files to its own storage. On a page that came over plain HTTP all of that is switched
 * off, whatever the browser: that is another matter, with a notice of its own (see `App`).
 */
export function canEditHere(): boolean {
  if (!window.isSecureContext) return true;
  const has = (name: string): boolean => name in window;
  return (
    ['VideoDecoder', 'AudioDecoder', 'VideoEncoder', 'WebGL2RenderingContext'].every(has) &&
    has('FileSystemFileHandle') &&
    'createWritable' in FileSystemFileHandle.prototype
  );
}
