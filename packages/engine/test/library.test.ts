import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decoderGap, MediaLibrary, posterSize, type MediaLocation } from '../src/media/library';
import { Patience } from '../src/media/patience';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('MediaLibrary', () => {
  it('asks again for media that was not available, and keeps an answer once there is one', async () => {
    let calls = 0;
    let location: MediaLocation | null = null;
    const library = new MediaLibrary(async () => {
      calls++;
      return location;
    });
    expect(await library.get('a')).toBeNull();
    expect(await library.get('a')).toBeNull();
    expect(await library.blob('a')).toBeNull();
    expect(calls).toBe(3);

    // The upload finished on a peer: the very next request sees the file.
    location = { blob: new Blob(['pixels']) };
    expect(await library.blob('a')).toBe(location.blob);
    expect(await library.blob('a')).toBe(location.blob);
    expect(calls).toBe(4);
  });

  it('asks for a file on a server in the way its location says', async () => {
    const plain = vi.fn(async () => new Response('pixels'));
    vi.stubGlobal('fetch', plain);
    const own = vi.fn(async () => new Response('pixels'));
    const far = { url: 'https://server.example/a?t=key', fetch: own as typeof fetch };
    for (const patience of [null, new Patience()]) {
      const library = new MediaLibrary(async () => far, patience);
      expect(await (await library.blob('a'))!.text()).toBe('pixels');
      // Nor is it read by asking in another way: neither here, nor by a worker.
      await library.get('a').catch(() => null);
    }
    expect(own).toHaveBeenCalled();
    expect(plain).not.toHaveBeenCalled();
  });

  const fixture = (name: string, part = 1): Blob => {
    const file = readFileSync(new URL(`../../../e2e/fixtures/${name}`, import.meta.url));
    return new Blob([new Uint8Array(file.subarray(0, file.length * part))]);
  };

  it('knows where a file ends that was cut off: from the file, or from whoever says where it is', async () => {
    const opened = async (location: MediaLocation) =>
      (await new MediaLibrary(async () => location).get('a'))!;
    expect(await opened({ blob: fixture('testsrc.mp4') })).toMatchObject({
      videoEnds: null,
      audioEnds: null,
    });
    // One with an index says it itself, and better than what was once noted of it.
    const half = await opened({ blob: fixture('testsrc.mp4', 0.5), ends: { video: 9, audio: 9 } });
    expect(half.videoEnds).toBeCloseTo(2, 0);
    expect(half.audioEnds).toBeCloseTo(2, 0);
    const webm = { blob: fixture('testsrc.webm', 0.5), ends: { video: 1.9, audio: 2.1 } };
    expect(await opened(webm)).toMatchObject({ videoEnds: 1.9, audioEnds: 2.1 });
  });

  it('does without a proxy that is black where the video is see-through, and says so', async () => {
    const onUselessProxy = vi.fn();
    const opened = async (blob: Blob, proxy: Blob) =>
      (await new MediaLibrary(async () => ({ blob, proxy, onUselessProxy })).get('a'))!;
    const media = await opened(fixture('overlay.webm'), fixture('red.webm'));
    expect(media.proxyInput).toBeNull();
    expect(onUselessProxy).toHaveBeenCalledTimes(1);
    await opened(fixture('overlay.webm'), fixture('overlay.webm'));
    await opened(fixture('red.webm'), fixture('red.webm'));
    expect(onUselessProxy).toHaveBeenCalledTimes(1);
  });

  it('shares one request between callers that ask at the same time', async () => {
    let calls = 0;
    let answer: (location: MediaLocation | null) => void = () => {};
    const library = new MediaLibrary(() => {
      calls++;
      return new Promise((resolve) => (answer = resolve));
    });
    const both = Promise.all([library.blob('a'), library.blob('a')]);
    const blob = new Blob(['pixels']);
    answer({ blob });
    expect(await both).toEqual([blob, blob]);
    expect(calls).toBe(1);
  });

  it('lets a failure stand for a moment instead of asking on every frame', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    const library = new MediaLibrary(async () => {
      calls++;
      throw new Error('server unreachable');
    });
    expect(await library.blob('a')).toBeNull();
    expect(await library.blob('a')).toBeNull();
    expect(await library.get('a')).toBeNull();
    expect(await library.get('a')).toBeNull();
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(2100);
    expect(await library.blob('a')).toBeNull();
    expect(calls).toBe(3);
  });

  it('tells a file that is not there from one that will not open', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    let location: MediaLocation | null = null;
    const library = new MediaLibrary(async () => {
      calls++;
      return location;
    });
    expect(await library.open('a')).toBe('missing');
    expect(await library.read('a')).toBe('missing');
    expect(warn).not.toHaveBeenCalled();

    // The upload finished, but what arrived is not media.
    location = { blob: new Blob(['not a video file at all'.repeat(40)]) };
    expect(await library.open('a')).toBe('unreadable');
    expect(await library.open('a')).toBe('unreadable');
    expect(await library.get('a')).toBeNull();
    expect(calls).toBe(3);
    expect(warn).toHaveBeenCalledTimes(1);
    // The bytes themselves are there for whoever wants them as they are.
    expect(await library.read('a')).toBe(location.blob);

    // The file is replaced by a good one and the session says so.
    location = null;
    library.invalidate('a');
    expect(await library.open('a')).toBe('missing');
  });

  it('reports bytes the server will not hand over as unreadable, and a resolver that fails as missing', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', async () => new Response('gone', { status: 500 }));
    const refused = new MediaLibrary(async () => ({ url: 'https://example.test/media/a' }));
    expect(await refused.read('a')).toBe('unreadable');
    expect(await refused.blob('a')).toBeNull();

    const lost = new MediaLibrary(async () => {
      throw new Error('storage unavailable');
    });
    expect(await lost.open('a')).toBe('missing');
    expect(await lost.read('a')).toBe('missing');
  });

  it('says once why an asset cannot be had, however often it is asked for again', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let requests = 0;
    vi.stubGlobal('fetch', async () => {
      requests++;
      return new Response('gone', { status: 500 });
    });
    const refused = new MediaLibrary(async () => ({ url: 'https://example.test/media/a' }));
    // Whatever shows the asset asks again every few seconds.
    for (let i = 0; i < 4; i++) {
      expect(await refused.read('a')).toBe('unreadable');
      await vi.advanceTimersByTimeAsync(3000);
    }
    expect(requests).toBe(4);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('[media] could not fetch a');
    // The session says the file changed: what happens to the next request is news again.
    refused.invalidate('a');
    expect(await refused.read('a')).toBe('unreadable');
    expect(warn).toHaveBeenCalledTimes(2);

    warn.mockClear();
    let reachable = false;
    const lost = new MediaLibrary(async () => {
      if (!reachable) throw new Error('storage unavailable');
      return null;
    });
    for (let i = 0; i < 3; i++) {
      expect(await lost.open('b')).toBe('missing');
      await vi.advanceTimersByTimeAsync(3000);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    // A resolver that answered and then fails again has a new problem.
    reachable = true;
    expect(await lost.open('b')).toBe('missing');
    reachable = false;
    expect(await lost.open('b')).toBe('missing');
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('lets go of a file that nothing reads any more, and has it again when it is asked for', async () => {
    let calls = 0;
    const library = new MediaLibrary(async () => {
      calls++;
      return { blob: fixture('testsrc.mp4') };
    });
    await library.get('a');
    await library.blob('b');
    expect(library.held().sort()).toEqual(['a', 'b']);
    library.close('a');
    expect(library.held()).toEqual(['b']);
    expect((await library.get('a'))?.video).toBeTruthy();
    expect(calls).toBe(3);
  });

  it('does not let an old failure displace the answer that replaced it', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    const blob = new Blob(['pixels']);
    const library = new MediaLibrary(async () => {
      if (++calls === 1) throw new Error('server unreachable');
      return { blob };
    });
    expect(await library.blob('a')).toBeNull();
    // The session learns the file has arrived and says so.
    library.invalidate('a');
    expect(await library.blob('a')).toBe(blob);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await library.blob('a')).toBe(blob);
    expect(calls).toBe(2);
  });
});

describe('a file of this device that is open', () => {
  const clip = readFileSync(new URL('../../../e2e/fixtures/testsrc.mp4', import.meta.url));

  it('is only said to be gone when it is doubted and cannot be read any more', async () => {
    const file = new File([clip], 'a.mp4');
    let lost = false;
    const slice = file.slice.bind(file);
    vi.spyOn(file, 'slice').mockImplementation((...args) => {
      const part = slice(...args);
      if (lost) part.arrayBuffer = () => Promise.reject(new DOMException('gone', 'NotReadableError'));
      return part;
    });
    const library = new MediaLibrary(async () => ({ blob: file }));
    const gone = vi.fn();
    library.onGone = gone;
    const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
    // What is not open is not looked at.
    library.doubt('a');
    expect(await library.get('a')).not.toBeNull();
    // A decoder that stumbles over a file which is there has another reason.
    library.doubt('a');
    await settle();
    expect(gone).not.toHaveBeenCalled();
    lost = true;
    library.doubt('a');
    await settle();
    expect(gone.mock.calls).toEqual([['a']]);
    // Opened anew meanwhile, from another copy: that one is not in doubt.
    library.doubt('a');
    library.invalidate('a');
    await settle();
    expect(gone).toHaveBeenCalledOnce();
    library.dispose();
  });
});

describe('a file that was cut off', () => {
  const clip = readFileSync(new URL('../../../e2e/fixtures/testsrc.mp4', import.meta.url));

  it('says how many seconds of its picture and of its sound are in it', async () => {
    const files: Record<string, File> = {
      whole: new File([clip], 'a.mp4'),
      half: new File([clip.subarray(0, clip.length / 2)], 'a.mp4'),
    };
    const library = new MediaLibrary(async (id) => ({ blob: files[id] }));
    expect(await library.get('whole')).toMatchObject({ videoEnds: null, audioEnds: null });
    const half = await library.get('half');
    expect(half!.videoEnds).toBeGreaterThan(1.5);
    expect(half!.videoEnds).toBeLessThan(2.5);
    expect(half!.audioEnds).toBeGreaterThan(1.5);
    expect(half!.audioEnds).toBeLessThan(2.5);
    library.dispose();
  });
});

describe('a server that cannot be reached', () => {
  const tone = readFileSync(new URL('../../../e2e/fixtures/tone.ogg', import.meta.url));
  const resolver = async (id: string): Promise<MediaLocation> => ({
    url: `https://example.test/media/${id}`,
  });

  /** The fixture as a server with ranges hands it over, whichever file is asked for. */
  const served = (init?: RequestInit): Response => {
    const from = Number(/bytes=(\d+)-/.exec(new Headers(init?.headers).get('Range') ?? '')?.[1] ?? 0);
    return new Response(new Uint8Array(tone.subarray(from)), {
      status: 206,
      headers: { 'Content-Range': `bytes ${from}-${tone.length - 1}/${tone.length}` },
    });
  };
  /** Fake timers, and a `fetch` that does what `answer` says. */
  const online = (answer: (url: string, init?: RequestInit) => Promise<Response>): void => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(answer));
  };
  const failed = () => Promise.reject(new TypeError('Failed to fetch'));
  const never = () => new Promise<Response>(() => {});
  /** What the promises have come to so far: `waiting` for the ones that are not settled. */
  const now = (all: Promise<unknown>[]): Promise<unknown[]> =>
    Promise.all(all.map((p) => Promise.race([p, Promise.resolve().then(() => 'waiting')])));

  it('is given up on within seconds by whoever has only so much patience, for all files at once', async () => {
    online(failed);
    const library = new MediaLibrary(resolver, new Patience());
    const asked = [library.open('a'), library.open('b'), library.read('c'), library.lacks('d')];
    await vi.advanceTimersByTimeAsync(3000);
    expect(await now(asked)).toEqual(Array(4).fill('waiting'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(await now(asked)).toEqual(Array(4).fill('unreachable'));
  });

  it('is waited for without end by playback, which has the file when the connection is back', async () => {
    let up = false;
    online((_, init) => (up ? Promise.resolve(served(init)) : failed()));
    const library = new MediaLibrary(resolver);
    const media = library.open('a');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(await now([media])).toEqual(['waiting']);
    up = true;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await media).toMatchObject({ assetId: 'a', local: false, video: null });
  });

  it('is asked again when the connection is only interrupted', async () => {
    let requests = 0;
    online((_, init) => (++requests <= 3 ? failed() : Promise.resolve(served(init))));
    const media = new MediaLibrary(resolver, new Patience()).open('a');
    await vi.advanceTimersByTimeAsync(5000);
    expect(await media).toMatchObject({ assetId: 'a', local: false });
  });

  it('is given up on when requests neither fail nor bring anything', async () => {
    online(never);
    const library = new MediaLibrary(resolver, new Patience());
    const asked = [library.open('a'), library.read('b'), library.lacks('c')];
    await vi.advanceTimersByTimeAsync(29_000);
    expect(await now(asked)).toEqual(Array(3).fill('waiting'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(await now(asked)).toEqual(Array(3).fill('unreachable'));
  });

  it('is not given up on for being slow, nor for keeping a file waiting while it sends another', async () => {
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    online(async (url, init) => {
      // One file is a minute and a half on its way, a piece every fifteen seconds. The other gets
      // its turn after that.
      if (url.endsWith('/queued')) {
        await wait(100_000);
        return served(init);
      }
      let pieces = 0;
      return new Response(
        new ReadableStream({
          async pull(to) {
            await wait(15_000);
            if (++pieces > 6) to.close();
            else to.enqueue(new Uint8Array(10));
          },
        }),
      );
    });
    const library = new MediaLibrary(resolver, new Patience());
    const asked = [library.read('slow'), library.open('queued')] as const;
    await vi.advanceTimersByTimeAsync(110_000);
    expect(await asked[0]).toMatchObject({ size: 60 });
    expect(await asked[1]).toMatchObject({ assetId: 'queued' });
  });

  it('is found again after it was given up on: the file has gone on being opened', async () => {
    let up = false;
    online((_, init) => (up ? Promise.resolve(served(init)) : failed()));
    const library = new MediaLibrary(resolver, new Patience());
    const first = library.open('a');
    await vi.advanceTimersByTimeAsync(7000);
    expect(await now([first])).toEqual(['unreachable']);
    // Whoever asks while it is still down hears so without waiting as long again.
    const second = library.open('a');
    await vi.advanceTimersByTimeAsync(1000);
    expect(await now([second])).toEqual(['unreachable']);
    up = true;
    await vi.advanceTimersByTimeAsync(1500);
    expect(await library.open('a')).toMatchObject({ assetId: 'a', local: false });
  });

  it('is given up on by the sound of an export, while the picture waits for the same file', async () => {
    let up = false;
    online((_, init) => (up ? Promise.resolve(served(init)) : failed()));
    const library = new MediaLibrary(resolver, new Patience(), false);
    const picture = library.open('a');
    const sound = library.open('a', true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await now([picture, sound])).toEqual(['waiting', 'unreachable']);
    up = true;
    await vi.advanceTimersByTimeAsync(1500);
    expect(await picture).toMatchObject({ assetId: 'a', local: false });
  });

  it('has nothing to do with how long a file on this device takes', async () => {
    online(failed);
    let give = (_: MediaLocation) => {};
    const library = new MediaLibrary(
      (id) => (id === 'here' ? new Promise((resolve) => (give = resolve)) : resolver(id)),
      new Patience(),
    );
    const asked = [library.open('a'), library.open('here')];
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await now(asked)).toEqual(['unreachable', 'waiting']);
    give({ blob: new Blob([new Uint8Array(tone)]) });
    vi.useRealTimers();
    expect(await asked[1]).toMatchObject({ assetId: 'here', local: true });
  });

  it('is not asked any more once the library is closed', async () => {
    online(failed);
    for (const library of [
      new MediaLibrary(resolver),
      new MediaLibrary(resolver, new Patience()),
      new MediaLibrary(resolver, new Patience(), false),
    ]) {
      void library.open('a');
      void library.read('b');
      await vi.advanceTimersByTimeAsync(3000);
      library.dispose();
      const requests = vi.mocked(fetch).mock.calls.length;
      expect(requests).toBeGreaterThan(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(vi.mocked(fetch).mock.calls.length).toBe(requests);
      vi.mocked(fetch).mockClear();
    }
  });

  it('has its sound read by a worker as well, also where asking for it takes more than an address', async () => {
    const ask = vi.fn(async (_input: unknown, init?: RequestInit) => served(init));
    vi.stubGlobal('fetch', ask);
    for (const more of [{}, { fetch: ask as typeof fetch }] satisfies Partial<MediaLocation>[]) {
      const library = new MediaLibrary(async (id) => ({ ...(await resolver(id)), ...more }));
      const media = await library.get('a');
      expect(media?.audio).toBeTruthy();
      expect(media!.offPage?.far).toBe(true);
    }
  });

  it('is told from one that answers and has no such file', async () => {
    online(async () => new Response('no such file', { status: 404 }));
    const library = new MediaLibrary(resolver, new Patience());
    const asked = [library.open('a'), library.read('b'), library.lacks('c')];
    await vi.advanceTimersByTimeAsync(100);
    expect(await now(asked)).toEqual(Array(3).fill('unreadable'));
  });
});

describe('posterSize', () => {
  /** What a portrait frame at the poster's width holds: the most a poster may. */
  const MOST = 320 * 569;

  it('makes the poster of a frame as wide as posters get', () => {
    expect(posterSize(1920, 1080)).toEqual({ width: 320, height: 180 });
    expect(posterSize(3840, 2160)).toEqual({ width: 320, height: 180 });
    expect(posterSize(1080, 1920)).toEqual({ width: 320, height: 569 });
  });

  it('gives a picture taller than a portrait frame fewer pixels across instead of more in all', () => {
    for (const [width, height] of [
      [1000, 4000],
      [600, 3600],
      [320, 1280],
      [750, 16000],
    ]) {
      const poster = posterSize(width, height);
      expect(poster.width * poster.height).toBeLessThanOrEqual(MOST * 1.01);
      expect(poster.width * poster.height).toBeGreaterThan(MOST * 0.95);
      // Its proportions are the picture's, to within the rounding of a side to whole pixels.
      expect(Math.abs(poster.height / poster.width / (height / width) - 1)).toBeLessThan(0.02);
    }
    expect(posterSize(600, 3600)).toEqual({ width: 174, height: 1045 });
  });

  it('never enlarges a picture', () => {
    expect(posterSize(100, 600)).toEqual({ width: 100, height: 600 });
    expect(posterSize(64, 64)).toEqual({ width: 64, height: 64 });
  });
});

describe('decoderGap', () => {
  it('finds out for itself what the page is missing', () => {
    // Node has neither decoder, and does not call itself a secure context or an insecure one.
    expect(decoderGap('video')).toBe('absent');

    vi.stubGlobal('isSecureContext', false);
    expect(decoderGap('video')).toBe('insecure');
    expect(decoderGap('audio')).toBe('insecure');

    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('VideoDecoder', class {});
    expect(decoderGap('video')).toBeNull();
    expect(decoderGap('audio')).toBe('absent');
  });
});
