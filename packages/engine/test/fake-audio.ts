/**
 * A stand-in for a Web Audio context that makes no sound and remembers everything: which nodes
 * were made, what each is connected to, what was written to each parameter, and which samples of
 * which buffer each source was told to play when. The mixer builds its graph on it as it does on a
 * browser's context, and a test reads off what was built.
 */
import type { WrappedAudioBuffer } from 'mediabunny';
import type { MediaLibrary } from '../src/media/library';
import type { SoundTrouble } from '../src/audio/sound';

/** What was written to a parameter, in order: the call, then its numbers. */
export type ParamEvent = ['set' | 'ramp' | 'target' | 'cancel', ...number[]];

export class FakeParam {
  events: ParamEvent[] = [];
  constructor(public value: number) {}
  setValueAtTime(value: number, time: number): this {
    this.events.push(['set', value, time]);
    return this;
  }
  linearRampToValueAtTime(value: number, time: number): this {
    this.events.push(['ramp', value, time]);
    return this;
  }
  setTargetAtTime(value: number, time: number, constant: number): this {
    this.events.push(['target', value, time, constant]);
    return this;
  }
  cancelScheduledValues(time: number): this {
    this.events.push(['cancel', time]);
    return this;
  }
  /** How many times everything written from some time on was taken back: once for each envelope written. */
  get written(): number {
    return this.events.filter((e) => e[0] === 'cancel').length;
  }
}

/** When an event written to a parameter takes hold, or from when on a `cancel` takes back. */
const timeOf = (e: ParamEvent): number => (e[0] === 'cancel' ? e[1] : e[2]);

/**
 * What stands written to a parameter, in order of time: every event that no later `cancel` took
 * back. A `cancel` takes back what lies at its time or after it, as a browser's does.
 */
export function standing(param: FakeParam): ParamEvent[] {
  let left: ParamEvent[] = [];
  for (const e of param.events) {
    if (e[0] === 'cancel') left = left.filter((x) => timeOf(x) < e[1]);
    else left.push(e);
  }
  // Events at one time stay in the order they were written in.
  return left
    .map((e, i): [ParamEvent, number] => [e, i])
    .sort((a, b) => timeOf(a[0]) - timeOf(b[0]) || a[1] - b[1])
    .map(([e]) => e);
}

/**
 * The value a parameter has at any time by what stands written to it now, worked out as a browser
 * does for values that are set and reached in straight lines: a value holds from its time on, and
 * towards a ramp the line from the event before it is followed. Before the first event it is the
 * parameter's own value.
 */
export function curveOf(param: FakeParam): (time: number) => number {
  const events = standing(param);
  if (events.some((e) => e[0] === 'target'))
    throw new Error('a value that is approached has no value worked out here');
  return (time) => {
    let value = param.value;
    let since = 0;
    for (const e of events) {
      if (e[2] <= time) {
        value = e[1];
        since = e[2];
        continue;
      }
      if (e[0] === 'ramp') return value + ((e[1] - value) * (time - since)) / (e[2] - since);
      break;
    }
    return value;
  };
}

/** The value a parameter has at `time` by what stands written to it (see `curveOf`). */
export const valueAt = (param: FakeParam, time: number): number => curveOf(param)(time);

export type NodeKind =
  | 'gain'
  | 'biquad'
  | 'compressor'
  | 'panner'
  | 'analyser'
  | 'splitter'
  | 'source'
  | 'constant'
  | 'worklet'
  | 'destination';

export class FakeNode {
  /** The nodes this one plays into. */
  readonly outs = new Set<FakeNode>();
  /** How many times it was disconnected. */
  unplugged = 0;
  channelCount = 2;
  channelCountMode = 'max';
  channelInterpretation = 'speakers';
  // A gain's.
  gain = new FakeParam(1);
  // A panner's.
  pan = new FakeParam(0);
  // A filter's.
  type = '';
  frequency = new FakeParam(350);
  Q = new FakeParam(1);
  // A compressor's.
  threshold = new FakeParam(-24);
  ratio = new FakeParam(12);
  attack = new FakeParam(0.003);
  release = new FakeParam(0.25);
  knee = new FakeParam(30);
  // An analyser's.
  fftSize = 2048;
  // A constant source's.
  offset = new FakeParam(1);
  // A source's.
  buffer: FakeBuffer | null = null;
  playbackRate = new FakeParam(1);
  onended: (() => void) | null = null;
  /** `start(when, offset, duration)` as it was called; null until it is. */
  started: { when: number; offset: number; duration: number | undefined } | null = null;
  stopped = false;
  /** The context time it was told to stop at; 0 for at once. */
  stopsAt = Infinity;

  constructor(
    readonly kind: NodeKind,
    readonly context: FakeContext,
  ) {}

  connect(to: FakeNode): FakeNode {
    this.outs.add(to);
    return to;
  }
  /** From everything it plays into, or from `to` alone, which it has to play into, as in a browser. */
  disconnect(to?: FakeNode): void {
    if (to && !this.outs.has(to)) throw new Error('the given destination is not connected');
    this.unplugged++;
    if (to) this.outs.delete(to);
    else this.outs.clear();
  }
  start(when = 0, offset = 0, duration?: number): void {
    this.started = { when, offset, duration };
  }
  stop(when = 0): void {
    this.stopped = true;
    this.stopsAt = Math.min(this.stopsAt, when);
  }
  getFloatTimeDomainData(into: Float32Array): void {
    into.fill(0);
  }
}

export class FakeBuffer {
  readonly duration: number;
  readonly data: Float32Array[];
  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.duration = length / sampleRate;
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(c: number): Float32Array {
    return this.data[c];
  }
  copyToChannel(from: Float32Array, c: number): void {
    this.data[c].set(from);
  }
  copyFromChannel(into: Float32Array, c: number): void {
    into.set(this.data[c].subarray(0, into.length));
  }
}

/** The node of a script on the audio thread: what it was made with, and what it has been told. */
export class FakeWorklet extends FakeNode {
  readonly told: unknown[] = [];
  readonly port = {
    onmessage: null as ((e: { data: unknown }) => void) | null,
    postMessage: (message: unknown): void => void this.told.push(message),
  };
  onprocessorerror: (() => void) | null = null;
  constructor(
    context: FakeContext,
    readonly name: string,
    readonly options: { processorOptions?: unknown } = {},
  ) {
    super('worklet', context);
    if (!context.modules.length) throw new Error(`${name} is not registered`);
    context.made.push(this);
  }
}

/** Gives a context the worklets of a browser. `load` says what comes of asking for a file, and when. */
export function withWorklets(ctx: FakeContext, load: (url: string) => Promise<void> = async () => {}): void {
  ctx.audioWorklet = {
    addModule: async (url) => {
      await load(url);
      ctx.modules.push(url);
    },
  };
}

export class FakeContext {
  currentTime = 0;
  /** The files of worklets that have been loaded; without `audioWorklet` it is an old browser. */
  readonly modules: string[] = [];
  audioWorklet: { addModule(url: string): Promise<void> } | undefined;
  readonly made: FakeNode[] = [];
  readonly destination = new FakeNode('destination', this);
  constructor(readonly sampleRate = 48000) {}

  private make(kind: NodeKind): FakeNode {
    const node = new FakeNode(kind, this);
    this.made.push(node);
    return node;
  }
  createGain = (): FakeNode => this.make('gain');
  createBiquadFilter = (): FakeNode => this.make('biquad');
  createDynamicsCompressor = (): FakeNode => this.make('compressor');
  createStereoPanner = (): FakeNode => this.make('panner');
  createAnalyser = (): FakeNode => this.make('analyser');
  createChannelSplitter = (): FakeNode => this.make('splitter');
  createBufferSource = (): FakeNode => this.make('source');
  createConstantSource = (): FakeNode => this.make('constant');
  createBuffer = (channels: number, length: number, rate: number): FakeBuffer =>
    new FakeBuffer(channels, length, rate);

  /** As a browser's context, for whoever builds on it. */
  get real(): BaseAudioContext {
    return this as unknown as BaseAudioContext;
  }

  /** How many nodes of each kind have been made. */
  count(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const n of this.made) out[n.kind] = (out[n.kind] ?? 0) + 1;
    return out;
  }

  /** The sources that were told to play and not stopped since. */
  playing(): FakeNode[] {
    return this.made.filter((n) => n.kind === 'source' && n.started && !n.stopped);
  }
}

/**
 * The nodes sound passes on its way from `node` to the speakers, `node` first. Where a node plays
 * into two (a track into the master and into its meter) the way that goes on to the speakers is
 * followed. Ends early at a node that plays into nothing.
 */
export function wayOut(node: FakeNode): FakeNode[] {
  const reaches = (n: FakeNode, seen = new Set<FakeNode>()): boolean =>
    n.kind === 'destination' || (!seen.has(n) && [...n.outs].some((o) => reaches(o, seen.add(n))));
  const way = [node];
  for (let at = node; at.kind !== 'destination';) {
    const next = [...at.outs].find((o) => reaches(o));
    if (!next) break;
    way.push((at = next));
  }
  return way;
}

/** The kinds of the nodes on the way out, for comparing two ways. */
export const kinds = (way: FakeNode[]): string => way.map((n) => n.kind).join(' > ');

/** Samples of a file that stand for their own place in it: sample `i` is `i + 1`, exact up to 2²⁴. */
export const BLOCK = 1024;

/**
 * A file's sound as its decoder gives it, for `Sound.prototype.buffers` to be replaced by: buffers
 * of `BLOCK` samples at `rate` in which every sample is its index in the file plus one, the buffer
 * that holds `from` first and then every one that starts before `to`. `asked` gets each read.
 */
export function countingSound(rate: number, seconds: number, asked: [number, number][] = []) {
  const blocks = Math.ceil((seconds * rate) / BLOCK);
  return async function* (
    from: number | undefined,
    to: number | undefined,
    _report: (trouble: SoundTrouble) => void,
  ): AsyncGenerator<WrappedAudioBuffer, void, unknown> {
    asked.push([from ?? 0, to ?? seconds]);
    const first = Math.max(0, Math.min(blocks - 1, Math.floor(((from ?? 0) * rate) / BLOCK + 1e-9)));
    for (let b = first; b < blocks && (b * BLOCK) / rate < (to ?? seconds); b++) {
      const buffer = new FakeBuffer(1, BLOCK, rate);
      for (let i = 0; i < BLOCK; i++) buffer.data[0][i] = b * BLOCK + i + 1;
      yield {
        buffer: buffer as unknown as AudioBuffer,
        timestamp: (b * BLOCK) / rate,
        duration: BLOCK / rate,
      };
    }
  };
}

/**
 * What the sources that play into `into` (or all that play, without it) put on the output, sample
 * by sample: for each output sample that one of them plays, the value it plays there. Only for
 * sources that play their buffer as it is, one sample of it to one of the output. A sample that
 * two of them play, or one that is placed between two samples, throws.
 */
export function heardOn(ctx: FakeContext, into?: FakeNode): Map<number, number> {
  const out = new Map<number, number>();
  const rate = ctx.sampleRate;
  for (const node of ctx.playing()) {
    if (into && !node.outs.has(into)) continue;
    const { when, offset, duration } = node.started!;
    const buffer = node.buffer!;
    if (buffer.sampleRate !== rate || node.playbackRate.value !== 1) throw new Error('not played as it is');
    const at = when * rate;
    const first = offset * rate;
    if (Math.abs(at - Math.round(at)) > 1e-6 || Math.abs(first - Math.round(first)) > 1e-6)
      throw new Error(`between samples: ${at}, ${first}`);
    const count =
      duration === undefined ? buffer.length - Math.round(first) : Math.ceil(duration * rate - 1e-6);
    for (let i = 0; i < count; i++) {
      const n = Math.round(at) + i;
      if (out.has(n)) throw new Error(`sample ${n} is played twice`);
      out.set(n, buffer.data[0][Math.round(first) + i]);
    }
  }
  return out;
}

/** A library in which every file in `have` opens as sound at `rate`, and every other is missing. */
export function fakeLibrary(have: readonly string[], rate = 48000): MediaLibrary {
  return {
    open: async (assetId: string) =>
      have.includes(assetId)
        ? { assetId, audio: { getSampleRate: async () => rate }, audioDecodable: true, audioStart: 0 }
        : 'missing',
  } as unknown as MediaLibrary;
}
