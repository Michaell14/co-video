/** Which browser and device the screens around sharing take themselves to be on, and which tabs they know of. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserHere, canEditHere, isPhone, localSetting } from '../src/features/share/device';
import { openElsewhere } from '../src/session/moves';

vi.mock('../src/ui/core', () => ({ toast: () => {} }));

afterEach(() => vi.unstubAllGlobals());

const as = (userAgent: string) => vi.stubGlobal('navigator', { userAgent });
const WEBKIT = 'AppleWebKit/537.36 (KHTML, like Gecko)';

describe('the browser', () => {
  it('is known by what it is built on', () => {
    as(`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${WEBKIT} Chrome/148.0.0.0 Safari/537.36 Edg/148.0.0.0`);
    expect(browserHere()).toEqual({ kind: 'chromium', version: 148 });
    as('Mozilla/5.0 (X11; Linux x86_64; rv:151.0) Gecko/20100101 Firefox/151.0');
    expect(browserHere()).toEqual({ kind: 'firefox', version: 151 });
    as(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Safari/605.1.15',
    );
    expect(browserHere().kind).toBe('safari');
    // Every browser on an iPhone is Safari, whatever it calls itself.
    as(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/148.0 Mobile/15E148',
    );
    expect(browserHere().kind).toBe('safari');
    as('something new');
    expect(browserHere().kind).toBe('other');
  });

  it('is asked to change a setting by the name it gives it', () => {
    as(`Mozilla/5.0 (X11; Linux x86_64) ${WEBKIT} Chrome/144.0.0.0 Safari/537.36`);
    expect(localSetting()).toBe('Local network access');
    as(`Mozilla/5.0 (X11; Linux x86_64) ${WEBKIT} Chrome/145.0.0.0 Safari/537.36`);
    expect(localSetting()).toBe('Apps on device');
    as('Mozilla/5.0 (X11; Linux x86_64; rv:151.0) Gecko/20100101 Firefox/151.0');
    expect(localSetting()).toBe('Device apps and services');
  });

  it('cannot edit as soon as one part is missing, unless the page is what switches them off', () => {
    const parts = {
      VideoDecoder: class {},
      AudioDecoder: class {},
      VideoEncoder: class {},
      WebGL2RenderingContext: class {},
    };
    class FileSystemFileHandle {
      createWritable() {}
    }
    vi.stubGlobal('FileSystemFileHandle', FileSystemFileHandle);
    const whole = { isSecureContext: true, ...parts, FileSystemFileHandle };
    vi.stubGlobal('window', whole);
    expect(canEditHere()).toBe(true);
    for (const name of Object.keys(parts)) {
      const { [name as keyof typeof parts]: _gone, ...rest } = whole;
      vi.stubGlobal('window', rest);
      expect(canEditHere(), name).toBe(false);
      vi.stubGlobal('window', { ...rest, isSecureContext: false });
      expect(canEditHere(), name).toBe(true);
    }
    vi.stubGlobal('window', whole);
    vi.stubGlobal('FileSystemFileHandle', class {});
    expect(canEditHere()).toBe(false);
  });
});

describe('a phone', () => {
  const on = (coarse: boolean, width: number, height: number): boolean => {
    vi.stubGlobal('matchMedia', () => ({ matches: coarse }));
    vi.stubGlobal('screen', { width, height });
    return isPhone();
  };

  it('has a finger for a pointer and a small screen, whichever way it is held', () => {
    expect(on(true, 390, 844)).toBe(true);
    expect(on(true, 844, 390)).toBe(true);
    expect(on(true, 820, 1180)).toBe(false);
    expect(on(false, 390, 844)).toBe(false);
    // What cannot say is a computer.
    vi.stubGlobal('matchMedia', undefined);
    expect(isPhone()).toBe(false);
  });
});

describe('the projects that are open in other tabs', () => {
  it('are known by the locks that the tabs hold', async () => {
    const held = [{ name: 'tandem.open.one' }, { name: 'tandem.publish' }, { name: 'tandem.open.two' }];
    vi.stubGlobal('navigator', { locks: { query: async () => ({ held }) } });
    expect(await openElsewhere()).toEqual(['one', 'two']);
    vi.stubGlobal('navigator', { locks: { query: () => Promise.reject(new Error('no')) } });
    expect(await openElsewhere()).toEqual([]);
    vi.stubGlobal('navigator', {});
    expect(await openElsewhere()).toEqual([]);
  });
});
