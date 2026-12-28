/**
 * What keeps the files of one recording in step with each other: a screen, a camera, a microphone and the
 * computer's sound, which know nothing of one another.
 *
 * Each of them counts time for itself, from a beginning of its own. And the crystal in a microphone runs a
 * little faster or slower than the clock of the computer: over an hour that comes to a tenth of a second
 * and more, which is seen on a mouth. So all times are turned into those of one clock (`OwnClock`), and a
 * sound is made as long as the time that went by while it was taken (`InStep`).
 */

/** Own times that are off by more than this (seconds) begin from somewhere else: another source took over. */
const ELSEWHERE = 5;
/** A time that goes back by more than this (seconds) was wrong before, or is another one now. */
const BACK = 0.003;
/** So many seconds are looked back on to tell how a source's own time lies to the clock. */
const LOOK_BACK = 9;

/**
 * Turns the times that a source gives its pieces into those of the clock that is read when they arrive.
 *
 * A piece arrives a little after it was taken, sometimes a lot, and never before. So the one that was
 * quickest within several seconds tells best how the two lie to each other. A computer that has too much
 * to do is behind with all of them for seconds, as when a recording begins. A mean, or the middle one,
 * would take them all for later than they were.
 *
 * The first few pieces of a sound are often told a time that is still to come, by up to seconds. That is
 * found out when the time of a source goes back, which it does only then or when another window is shared.
 */
export class OwnClock {
  /** How far the quickest piece of each second lay behind its own time. */
  private least: number[] = [];
  private second = -Infinity;
  private before = -Infinity;

  /** When the piece that calls its time `own` was taken, `now` being the time at which it arrived. */
  at(own: number, now: number): number {
    const lies = now - own;
    if (own < this.before - BACK || (this.least.length && Math.abs(lies - this.offset) > ELSEWHERE)) {
      this.least = [];
      this.second = -Infinity;
    }
    this.before = own;
    if (now - this.second >= 1) {
      this.second = now;
      this.least.push(lies);
      if (this.least.length > LOOK_BACK) this.least.shift();
    } else {
      const last = this.least.length - 1;
      this.least[last] = Math.min(this.least[last], lies);
    }
    return own + this.offset;
  }

  private get offset(): number {
    return Math.min(...this.least);
  }
}

/** A hole of this many seconds in a sound is filled with silence. Less is a time told a little wrong. */
const HOLE = 0.04;
/** When the sound is off by this much (seconds) it is brought back, and until it is off by no more than … */
const OFF = 0.004;
/** … this. */
const CLOSE = 0.0005;
/** How much of what is found out from one piece is believed at once. */
const BELIEVED = 0.03;

/** What is to be done with a piece of a sound before it is written. */
export interface Step {
  /** So many frames of silence come before it. */
  silence: number;
  /** It is made longer by one frame, or shorter. Nobody hears that in a piece of a hundredth of a second. */
  stretch: -1 | 0 | 1;
}

/** Makes a sound as long as the time it was taken in. */
export class InStep {
  private written = 0;
  private due = 0;
  private bringing = false;

  /** `rate` is how many frames a second are written, and `from` the time of the clock at which they begin. */
  constructor(
    private readonly rate: number,
    private readonly from: number,
  ) {}

  /** For a piece of `frames` that was taken at `at`. */
  next(at: number, frames: number): Step {
    const missing = at - this.from - this.written / this.rate;
    let silence = 0;
    if (missing - this.due > HOLE) {
      // All of what is missing, so that nothing remains to be brought back. Where there was too much of it
      // before there may be none missing even now, and what is written already cannot be taken away.
      silence = Math.max(0, Math.round(missing * this.rate));
      this.due = missing - silence / this.rate;
    } else this.due += (missing - this.due) * BELIEVED;
    const off = Math.abs(this.due);
    this.bringing = off > (this.bringing ? CLOSE : OFF);
    const stretch = this.bringing && frames > 2 ? (this.due > 0 ? 1 : -1) : 0;
    this.written += silence + frames + stretch;
    this.due -= stretch / this.rate;
    return { silence, stretch };
  }
}

/** `channel` drawn out or pushed together to `length` samples. */
export function drawn(channel: Float32Array, length: number): Float32Array {
  if (length === channel.length) return channel;
  const out = new Float32Array(length);
  const step = length > 1 ? (channel.length - 1) / (length - 1) : 0;
  for (let i = 0; i < length; i++) {
    const at = i * step;
    const k = Math.min(channel.length - 1, Math.floor(at));
    const next = channel[Math.min(channel.length - 1, k + 1)];
    out[i] = channel[k] + (next - channel[k]) * (at - k);
  }
  return out;
}

/** Where bytes are written to: a file of the device, opened by a worker. */
export interface Paper {
  /** Throws when there is no room for them. */
  write(bytes: Uint8Array<ArrayBuffer>, at: number): void;
  /** What was written is on the device once this is done, whatever happens to the browser. */
  flush(): void;
  close(): void;
}

const HEAD = 44;

/** The first bytes of a WAV file with 16-bit samples and `bytes` of sound in it. */
export function wavHead(channels: number, rate: number, bytes: number): Uint8Array<ArrayBuffer> {
  const head = new DataView(new ArrayBuffer(HEAD));
  const word = (at: number, text: string): void =>
    [...text].forEach((c, i) => head.setUint8(at + i, c.charCodeAt(0)));
  // More than 4 GB cannot be said in there. Then as much is said as can be.
  const most = 0xffffffff - HEAD;
  word(0, 'RIFF');
  head.setUint32(4, Math.min(most, bytes) + HEAD - 8, true);
  word(8, 'WAVEfmt ');
  head.setUint32(16, 16, true);
  head.setUint16(20, 1, true);
  head.setUint16(22, channels, true);
  head.setUint32(24, rate, true);
  head.setUint32(28, rate * channels * 2, true);
  head.setUint16(32, channels * 2, true);
  head.setUint16(34, 16, true);
  word(36, 'data');
  head.setUint32(40, Math.min(most, bytes), true);
  return new Uint8Array(head.buffer);
}

/**
 * A sound written as it comes, uncompressed, which has an exact length and can be cut at every sample.
 * How long it is stands at its beginning and is written anew with every `flush`, so what is on the device
 * is a whole file at every moment.
 */
export class WavWriter {
  private bytes = 0;

  constructor(
    private readonly paper: Paper,
    readonly channels: number,
    readonly rate: number,
  ) {
    paper.write(wavHead(channels, rate, 0), 0);
  }

  get seconds(): number {
    return this.bytes / (this.rate * this.channels * 2);
  }

  /** The bytes of the file. */
  get size(): number {
    return HEAD + this.bytes;
  }

  silence(frames: number): void {
    // A long one a piece at a time.
    for (let left = frames; left > 0; left -= this.rate)
      this.put(new Int16Array(Math.min(left, this.rate) * this.channels));
  }

  /** One list for each channel, all of them equally long. */
  add(channels: readonly Float32Array[]): void {
    const frames = channels[0]?.length ?? 0;
    const out = new Int16Array(frames * this.channels);
    for (let c = 0; c < this.channels; c++) {
      // A single one is heard on both sides.
      const from = channels[Math.min(c, channels.length - 1)];
      for (let i = 0; i < frames; i++)
        out[i * this.channels + c] = Math.round(Math.max(-1, Math.min(1, from[i])) * 32767);
    }
    this.put(out);
  }

  private put(samples: Int16Array<ArrayBuffer>): void {
    this.paper.write(new Uint8Array(samples.buffer), HEAD + this.bytes);
    this.bytes += samples.byteLength;
  }

  flush(): void {
    this.paper.write(wavHead(this.channels, this.rate, this.bytes), 0);
    this.paper.flush();
  }
}
