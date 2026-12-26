/**
 * Sound decoded by a worker (`src/audio/offpage.ts`), with both of its ends in this process: the
 * worker's side is the real one, over Mediabunny and a real file, and what the two say to each
 * other goes through a stand-in for `Worker` that can be slow, absent or broken.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_FORMATS, AudioSample, AudioSampleSink, BlobSource, Input } from 'mediabunny';
import { PIECES, type Answer, type Ask, type Errand, type Hello } from '../src/audio/offpage';
import { serve } from '../src/audio/offpage.worker';
import { FakeBuffer } from './fake-audio';

const RATE = 8000;

/** A mono WAV file of `seconds`, in which sample `i` is `i % 30000`: samples tell their place. */
function wav(seconds: number): Blob {
  const samples = Int16Array.from({ length: seconds * RATE }, (_, i) => i % 30000);
  const head = new DataView(new ArrayBuffer(44));
  const text = (at: number, s: string) => [...s].forEach((c, i) => head.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  head.setUint32(4, 36 + samples.byteLength, true);
  text(8, 'WAVEfmt ');
  head.setUint32(16, 16, true);
  head.setUint16(20, 1, true);
  head.setUint16(22, 1, true);
  head.setUint32(24, RATE, true);
  head.setUint32(28, RATE * 2, true);
  head.setUint16(32, 2, true);
  head.setUint16(34, 16, true);
  text(36, 'data');
  head.setUint32(40, samples.byteLength, true);
  return new Blob([head.buffer, samples]);
}

/** What the workers of a test are to do, and what was said to them and by them. */
const stage = {
  /** `none`: the browser will not start one. `broken`: its script fails. `mute`: it has no decoder. */
  as: 'works' as 'works' | 'none' | 'broken' | 'mute',
  made: 0,
  stopped: 0,
  asks: [] as Ask[],
  answers: [] as Answer[],
  /** Breaks the worker that is up. */
  fail: () => {},
};

/** `Worker`, with the worker's side of `OffPage` behind it. Messages are copied, and take a turn. */
class StandIn {
  onmessage: ((e: { data: Answer | Hello | Errand }) => void) | null = null;
  onerror: (() => void) | null = null;
  private up = true;
  private readonly take = serve({
    postMessage: (message, transfer) => {
      if ('read' in message) stage.answers.push(message);
      this.say(structuredClone(message, { transfer: transfer as never }));
    },
  });

  constructor() {
    if (stage.as === 'none') throw new DOMException('Refused.', 'SecurityError');
    stage.made++;
    stage.fail = () => this.onerror?.();
    if (stage.as === 'broken') setTimeout(() => this.onerror?.());
    else this.say({ decodes: stage.as !== 'mute' });
  }

  private say(data: Answer | Hello | Errand): void {
    setTimeout(() => this.up && this.onmessage?.({ data }));
  }

  postMessage(message: Ask): void {
    stage.asks.push(message);
    if (stage.as === 'works') setTimeout(() => this.up && this.take(message));
  }

  terminate(): void {
    this.up = false;
    stage.stopped++;
  }
}

const turns = async (count = 20): Promise<void> => {
  for (let i = 0; i < count; i++) await new Promise((r) => setTimeout(r));
};

let OffPage: typeof import('../src/audio/offpage').OffPage;
let warm: typeof import('../src/audio/offpage').warm;

beforeEach(async () => {
  Object.assign(stage, { as: 'works', made: 0, stopped: 0, asks: [], answers: [], fail: () => {} });
  vi.stubGlobal('Worker', StandIn);
  vi.stubGlobal('location', { href: 'https://tandem.test/app/p/1' });
  vi.stubGlobal(
    'AudioBuffer',
    class extends FakeBuffer {
      constructor(o: AudioBufferOptions) {
        super(o.numberOfChannels!, o.length, o.sampleRate);
      }
    },
  );
  // Whether a worker decodes here is found out once for a page: each test is a page of its own.
  vi.resetModules();
  ({ OffPage, warm } = await import('../src/audio/offpage'));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** Reads all of it, as `[time, first sample, samples]` for each buffer. */
async function all(read: AsyncIterable<{ buffer: AudioBuffer; timestamp: number; duration: number }>) {
  const out: [number, number, number][] = [];
  for await (const { buffer, timestamp, duration } of read) {
    expect(duration).toBe(buffer.length / buffer.sampleRate);
    out.push([timestamp, Math.round(buffer.getChannelData(0)[0] * 32768), buffer.length]);
  }
  return out;
}

/** What the page's own sink gives for the same stretch of the same file. */
async function direct(blob: Blob, from?: number, to?: number) {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const out: [number, number, number][] = [];
  for await (const s of new AudioSampleSink((await input.getPrimaryAudioTrack())!).samples(from, to)) {
    const samples = new Float32Array(s.numberOfFrames);
    s.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
    out.push([s.timestamp, Math.round(samples[0] * 32768), samples.length]);
    s.close();
  }
  input.dispose();
  return out;
}

const PIECE = 16_000;

/** A server that has `blob`, and is asked through a `fetch` of the caller's: what it is asked, and gives. */
function guarded(blob: Blob) {
  const server = {
    asked: [] as { url: string; range: string | null; signal: AbortSignal }[],
    given: 0,
    answer: null as (() => Response) | null,
    fetch: vi.fn(async (input: unknown, init?: RequestInit) => {
      const range = new Headers(init?.headers).get('Range');
      const signal = init!.signal!;
      server.asked.push({ url: String(input), range, signal });
      if (server.answer) return server.answer();
      let at = Number(/^bytes=(\d+)-$/.exec(range!)![1]);
      const headers = { 'Content-Range': `bytes ${at}-${blob.size - 1}/${blob.size}` };
      const body = new ReadableStream<Uint8Array>(
        {
          pull: async (c) => {
            if (signal.aborted) return c.error(signal.reason);
            const piece = new Uint8Array(await blob.slice(at, at + PIECE).arrayBuffer());
            if (!piece.length) return c.close();
            at += PIECE;
            server.given++;
            c.enqueue(piece);
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(body, { status: 206, headers });
    }),
  };
  return server;
}

describe('a file’s sound from a worker', () => {
  it('is the buffers the page’s own decoder gives, at the same times', async () => {
    const blob = wav(12);
    const page = await direct(blob);
    expect(page.length).toBeGreaterThan(10);
    expect(await all(new OffPage({ blob }).buffers())).toEqual(page);
    const part = await direct(blob, 3.01, 9.5);
    expect(part.length).toBeLessThan(page.length);
    expect(await all(new OffPage({ blob }).buffers(3.01, 9.5))).toEqual(part);
  });

  it('is decoded no further ahead of the page than a few seconds, and on when the page has taken some', async () => {
    const read = new OffPage({ blob: wav(60) }).buffers();
    const got = [(await read.next()).value!];
    await turns(80);
    const given = () => stage.answers.flatMap((a) => a.sound).reduce((sum, d) => sum + d.channels.length, 0);
    const before = stage.answers.length;
    expect(before).toBeLessThanOrEqual(21);
    await turns(80);
    expect(stage.answers.length).toBe(before);
    // Taking one answer’s worth makes room for one.
    while (stage.asks.filter((a) => a.ask === 'more').length < 3) got.push((await read.next()).value!);
    await turns(80);
    expect(stage.answers.length).toBe(before + 2);
    expect(given()).toBeGreaterThan(got.length);
    await read.return();
  });

  it('is not decoded any further once the page has stopped reading', async () => {
    const read = new OffPage({ blob: wav(60) }).buffers();
    await read.next();
    await read.return();
    await turns(80);
    const { length } = stage.answers;
    expect(stage.asks.at(-1)!.ask).toBe('stop');
    await turns(80);
    expect(stage.answers.length).toBe(length);
  });

  it('comes from one worker and one opened file however many read it, until the last file is closed', async () => {
    const a = new OffPage({ blob: wav(3) });
    const b = new OffPage({ blob: wav(2) });
    const [one, two, other] = await Promise.all([all(a.buffers()), all(a.buffers(1)), all(b.buffers())]);
    expect(two).toEqual(one.slice(-two.length));
    expect(other.length).toBeLessThan(one.length);
    expect(stage.made).toBe(1);
    a.close();
    expect(stage.asks.at(-1)!.ask).toBe('close');
    expect(stage.stopped).toBe(0);
    b.close();
    expect(stage.stopped).toBe(1);
    // A file that was never read is nothing to the worker.
    new OffPage({ blob: wav(1) }).close();
    expect(stage.made).toBe(1);
    // The next file has a worker again.
    expect((await all(new OffPage({ blob: wav(1) }).buffers())).length).toBeGreaterThan(0);
    expect(stage.made).toBe(2);
  });

  it('is not left half decoded in the worker when its file is closed and others stay open', async () => {
    let open = 0;
    let given = 0;
    /** What it was given and has not closed. */
    const kept = new Set<AudioSample>();
    const { close } = AudioSample.prototype;
    vi.spyOn(AudioSample.prototype, 'close').mockImplementation(function (this: AudioSample) {
      kept.delete(this);
      close.call(this);
    });
    const { samples } = AudioSampleSink.prototype;
    vi.spyOn(AudioSampleSink.prototype, 'samples').mockImplementation(async function* (
      this: AudioSampleSink,
      ...range
    ) {
      open++;
      try {
        for await (const sample of samples.apply(this, range)) {
          given++;
          kept.add(sample);
          yield sample;
        }
      } finally {
        open--;
      }
    });
    const other = new OffPage({ blob: wav(1) });
    await all(other.buffers());
    // Read as far ahead as it may be, and in the middle of it: neither goes on, and neither waits on.
    for (const wait of [80, 0]) {
      const file = new OffPage({ blob: wav(60) });
      const read = file.buffers();
      await read.next();
      await turns(wait);
      expect(open).toBe(1);
      file.close();
      await turns(80);
      expect(open).toBe(0);
    }
    expect(stage.stopped).toBe(0);
    // Of what it did decode it has kept nothing either.
    expect(given).toBeGreaterThan(20);
    expect(kept.size).toBe(0);
    vi.restoreAllMocks();
  });

  it('ends as the sound of a closed file does when the file is closed', async () => {
    const file = new OffPage({ blob: wav(60) });
    const read = file.buffers();
    await read.next();
    file.close();
    await expect(all(read)).rejects.toMatchObject({ name: 'InputDisposedError' });
    await expect(file.buffers().next()).rejects.toMatchObject({ name: 'InputDisposedError' });
  });

  it('fails with what the decoder said, by its name and in its words', async () => {
    const fails = vi.spyOn(AudioSampleSink.prototype, 'samples').mockImplementation(async function* () {
      throw new DOMException('Decoding error.', 'EncodingError');
    });
    const file = new OffPage({ blob: wav(1) });
    await expect(all(file.buffers())).rejects.toMatchObject({
      name: 'EncodingError',
      message: 'Decoding error.',
    });
    fails.mockRestore();
    expect((await all(file.buffers())).length).toBeGreaterThan(0);
    // A file that is no sound at all.
    await expect(all(new OffPage({ blob: new Blob(['no']) }).buffers())).rejects.toThrow();
  });

  it('is left to the page for a file that the worker cannot open, and for no other', async () => {
    const opens = vi
      .spyOn(Input.prototype, 'getPrimaryAudioTrack')
      .mockRejectedValue(new Error('403 Forbidden'));
    const shut = new OffPage({ blob: wav(1) });
    const other = new OffPage({ blob: wav(1) });
    expect(shut.usable).toBe(true);
    await expect(all(shut.buffers())).rejects.toMatchObject({ name: 'OffPageLost' });
    expect(shut.usable).toBe(false);
    opens.mockRestore();
    // It is not asked for again: the page has the file open.
    const { length } = stage.asks;
    await expect(all(shut.buffers())).rejects.toMatchObject({ name: 'OffPageLost' });
    expect(stage.asks.length).toBe(length);
    expect(other.usable).toBe(true);
    expect((await all(other.buffers())).length).toBeGreaterThan(0);
    expect(stage.made).toBe(1);
  });

  it('names a file on the server by its whole address, with what it takes to be let in', async () => {
    const read = new OffPage({ url: '/api/media/1', headers: { 'x-token': 'a' }, proxy: wav(1) }).buffers(1);
    void read.next().catch(() => {});
    expect(stage.asks[0]).toMatchObject({
      from: 1,
      at: { url: 'https://tandem.test/api/media/1', headers: { 'x-token': 'a' } },
    });
    expect((stage.asks[0] as Ask & { ask: 'read' }).at).not.toHaveProperty('proxy');
  });

  it('is that of a file which the page alone can ask for, and the worker asks for nothing', async () => {
    const byItself = vi.fn(async (_input: unknown) => new Response('no', { status: 500 }));
    vi.stubGlobal('fetch', byItself);
    const blob = wav(12);
    const server = guarded(blob);
    const file = new OffPage({ url: '/media/1?t=key', fetch: server.fetch as typeof fetch });
    expect(await all(file.buffers())).toEqual(await direct(blob));
    expect(await all(file.buffers(3.01, 9.5))).toEqual(await direct(blob, 3.01, 9.5));
    expect(byItself.mock.calls.filter(([input]) => String(input).includes('/media/1?t=key'))).toEqual([]);
    for (const { url } of server.asked) expect(url).toBe('https://tandem.test/media/1?t=key');
  });

  it('has no more of such a file handed over than it has room for, and lets go of it when closed', async () => {
    const server = guarded(wav(600));
    const file = new OffPage({ url: '/media/1', fetch: server.fetch as typeof fetch });
    const read = file.buffers();
    await read.next();
    await turns(200);
    const { given } = server;
    // What was decoded ahead, what waits to be, and what the reader has asked for beside it.
    expect(given * PIECE).toBeLessThan(600 * RATE * 2 * 0.5);
    await turns(200);
    expect(server.given).toBe(given);
    const other = new OffPage({ blob: wav(1) });
    await all(other.buffers());
    file.close();
    await turns();
    expect(server.asked.every(({ signal }) => signal.aborted)).toBe(true);
    expect(stage.stopped).toBe(0);
    // The last one takes the worker with it, which can say nothing any more.
    other.close();
    const last = new OffPage({ url: '/media/1', fetch: server.fetch as typeof fetch });
    await last.buffers().next();
    last.close();
    expect(stage.stopped).toBe(2);
    expect(server.asked.every(({ signal }) => signal.aborted)).toBe(true);
  });

  it('is not cut short by a request of a worker that has gone, which is answered late', async () => {
    let late = (_: Response): void => {};
    const slow = vi.fn(() => new Promise<Response>((resolve) => (late = resolve)));
    const gone = new OffPage({ url: '/media/1', fetch: slow as unknown as typeof fetch });
    void gone
      .buffers()
      .next()
      .catch(() => {});
    await turns();
    expect(slow).toHaveBeenCalledTimes(1);
    gone.close();
    // The next worker gives its requests the same numbers.
    const blob = wav(120);
    const server = guarded(blob);
    const read = new OffPage({ url: '/media/2', fetch: server.fetch as typeof fetch }).buffers();
    const first = await read.next();
    expect(stage.made).toBe(2);
    late(Response.json({ error: 'gone' }, { status: 404 }));
    await turns();
    const rest = await all(read);
    expect(rest.length + (first.done ? 0 : 1)).toBe((await direct(blob)).length);
  }, 20_000);

  it('is left to the page when such a file is refused, and the worker goes on with others', async () => {
    const gone = Object.assign(guarded(wav(1)), {
      answer: () => Response.json({ error: 'gone' }, { status: 404 }),
    });
    const file = new OffPage({ url: '/media/1', fetch: gone.fetch as typeof fetch });
    await expect(all(file.buffers())).rejects.toMatchObject({ name: 'OffPageLost' });
    expect(file.usable).toBe(false);
    // An answer that a `Response` cannot be made of, with a body, is no answer. It is asked again.
    const empty = Object.assign(guarded(wav(1)), { answer: () => new Response(null, { status: 204 }) });
    const waits = new OffPage({ url: '/media/2', fetch: empty.fetch as typeof fetch });
    const read = waits.buffers().next();
    await turns();
    expect(empty.asked).toHaveLength(1);
    expect((await all(new OffPage({ blob: wav(1) }).buffers())).length).toBeGreaterThan(0);
    expect(stage.made).toBe(1);
    waits.close();
    await expect(read).rejects.toMatchObject({ name: 'InputDisposedError' });
  });

  it.each(['none', 'broken', 'mute'] as const)(
    'is lost at once where no worker decodes (%s), and is not asked for again',
    async (as) => {
      stage.as = as;
      const file = new OffPage({ blob: wav(1) });
      expect(file.usable).toBe(true);
      await expect(all(file.buffers())).rejects.toMatchObject({ name: 'OffPageLost' });
      expect(file.usable).toBe(false);
      expect(new OffPage({ blob: wav(1) }).usable).toBe(false);
      await expect(all(new OffPage({ blob: wav(1) }).buffers())).rejects.toMatchObject({
        name: 'OffPageLost',
      });
      expect(stage.made).toBe(as === 'none' ? 0 : 1);
    },
  );

  it('is lost part-way when the worker breaks', async () => {
    const file = new OffPage({ blob: wav(60) });
    const read = file.buffers();
    await read.next();
    stage.fail();
    await expect(all(read)).rejects.toMatchObject({ name: 'OffPageLost' });
    expect(file.usable).toBe(false);
  });

  it('is not to be had where there are no workers', () => {
    vi.stubGlobal('Worker', undefined);
    expect(new OffPage({ blob: wav(1) }).usable).toBe(false);
  });

  it('is had at hand from a place on before anybody plays it, and let go of again', async () => {
    const file = new OffPage({ blob: wav(60) });
    const ready = warm(file, 30);
    expect(ready.there).toBe(false);
    await turns(80);
    expect(ready.there).toBe(true);
    const [asked] = stage.asks;
    expect(asked).toMatchObject({ ask: 'read', from: 30, to: 35 });
    // Read to its end, it is over by itself. One that is of no use any more is stopped.
    const useless = warm(file, 40);
    useless.stop();
    await turns(80);
    const { length } = stage.answers;
    await turns(80);
    expect(stage.answers.length).toBe(length);
    expect(stage.asks.at(-1)!.ask).toBe('stop');
    expect(useless.there).toBe(false);
  });

  it('is never at hand where no worker gives it', async () => {
    stage.as = 'none';
    const ready = warm(new OffPage({ blob: wav(3) }), 0);
    await turns();
    expect(ready.there).toBe(false);
  });

  it('is told apart by whether its file is here or on the server', () => {
    expect(new OffPage({ blob: wav(1) }).far).toBe(false);
    expect(new OffPage({ url: '/api/media/a' }).far).toBe(true);
  });
});
