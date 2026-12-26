/**
 * The end of a preview's mix: the project's fader, the limiter with its measuring, the meters, and
 * the volume at which somebody listens.
 *
 *   tracks ─► input (the project's fader) ─► [limiter] ─► meters ─► monitor (the viewer's volume) ─► out
 *
 * What the meters and the loudness show is what an export would have, however loud somebody listens.
 *
 * The limiter runs in an audio worklet, whose file the browser has to load first. It is asked for
 * when a project is opened (`fetchMaster`), so that it is there when somebody presses play. Where it
 * does not come, the sound goes past it: everything is heard as it was before there was a limiter,
 * and `limits` says so.
 */
import { MasterChain, type MasterReading, type Project, dbToGain } from '@tandem/core';
import url from './master.worklet.ts?worker&url';

/** What the limiter goes by. */
export interface MasterSettings {
  limiter: boolean;
  ceilingDb: number;
}

/** What the page asks of the worklet. */
export type MasterAsk = MasterSettings | { counting: boolean };

/** Seconds a play waits for the file of the worklet at the most. */
const PATIENCE = 1.5;

/** Have the browser get the file of the worklet, so that it is at hand when the first sound is to play. */
export function fetchMaster(): void {
  if (typeof document === 'undefined') return;
  // Nothing depends on it: when it fails, the worklet asks for the file itself.
  void fetch(url).catch(() => {});
}

/** The gain of the project's fader, as a parameter of a browser holds it. */
export const masterGain = (project: Project): number => Math.fround(dbToGain(project.settings.masterVolume));

const settingsOf = ({ settings }: Project): MasterSettings => ({
  limiter: settings.limiter,
  ceilingDb: settings.ceiling,
});

export class Master {
  /** The project's fader: everything that is heard in a preview goes into it. */
  readonly input: GainNode;
  /** How loud somebody listens, which is no part of the project. */
  readonly monitor: GainNode;
  readonly analysers: [AnalyserNode, AnalyserNode];
  /**
   * Settled once it is known whether there is a limiter, and after `PATIENCE` at the latest: a server
   * that does not answer is no reason for silence. It never fails.
   */
  readonly ready: Promise<void>;
  /** Whether `ready` is settled. */
  settled = false;
  /** Told ten times a second what has gone through, while it counts. */
  onReading: ((reading: MasterReading) => void) | null = null;

  private readonly split: ChannelSplitterNode;
  private node: AudioWorkletNode | null = null;
  /** The file of the worklet has come. */
  private loaded = false;
  private settings: MasterSettings = { limiter: true, ceilingDb: -1 };
  private counting = false;
  private disposed = false;

  constructor(private readonly ctx: BaseAudioContext) {
    this.input = ctx.createGain();
    this.monitor = ctx.createGain();
    this.split = ctx.createChannelSplitter(2);
    const left = ctx.createAnalyser();
    const right = ctx.createAnalyser();
    left.fftSize = right.fftSize = 1024;
    this.split.connect(left, 0);
    this.split.connect(right, 1);
    this.analysers = [left, right];
    this.monitor.connect(ctx.destination);
    this.patch(this.input);
    this.ready = this.load().then(() => {
      this.settled = true;
    });
  }

  private patch(tail: AudioNode): void {
    tail.connect(this.split);
    tail.connect(this.monitor);
  }

  private async load(): Promise<void> {
    // Not in a page that is not served securely, and not in an old browser.
    const { audioWorklet } = this.ctx;
    if (!audioWorklet || typeof AudioWorkletNode === 'undefined') return;
    const loading = audioWorklet.addModule(url).then(
      () => {
        this.loaded = true;
      },
      (err: unknown) => console.warn('[audio] the limiter could not be loaded', err),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      loading,
      new Promise<void>((resolve) => (timer = setTimeout(resolve, PATIENCE * 1000))),
    ]);
    clearTimeout(timer);
    this.insert();
  }

  /** Put the limiter into the path, once its file is there: before anything plays, and never in the middle of it. */
  private insert(): void {
    if (this.node || !this.loaded || this.disposed) return;
    let node: AudioWorkletNode;
    try {
      node = new AudioWorkletNode(this.ctx, 'tandem-master', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        // Always two channels, whatever plays: with one of them silent the other must not become both.
        channelCount: 2,
        channelCountMode: 'explicit',
        processorOptions: this.settings,
      });
    } catch (err) {
      console.warn('[audio] the limiter could not be started', err);
      this.loaded = false;
      return;
    }
    node.port.onmessage = ({ data }: MessageEvent<MasterReading>) => this.onReading?.(data);
    // It broke on the audio thread, and gives silence from then on: it is taken out again.
    node.onprocessorerror = () => {
      if (this.node !== node) return;
      this.node = null;
      this.loaded = false;
      node.disconnect();
      this.input.disconnect();
      this.patch(this.input);
    };
    this.node = node;
    if (this.counting) this.tell({ counting: true });
    this.input.disconnect();
    this.input.connect(node);
    this.patch(node);
  }

  private tell(ask: MasterAsk): void {
    this.node?.port.postMessage(ask);
  }

  /** Whether what is heard goes through the limiter. An export's always does. */
  get limits(): boolean {
    return this.node !== null;
  }

  /** Seconds by which what is heard is late for it. */
  get latency(): number {
    return this.node ? latencyAt(this.ctx.sampleRate) : 0;
  }

  /** Bring the fader and the limiter in line with the project: at once, before it plays, or gliding there. */
  sync(project: Project, immediate: boolean): void {
    if (immediate) this.insert();
    const next = settingsOf(project);
    if (next.limiter !== this.settings.limiter || next.ceilingDb !== this.settings.ceilingDb) {
      this.settings = next;
      this.tell(next);
    }
    const { gain } = this.input;
    if (immediate) gain.value = masterGain(project);
    else gain.setTargetAtTime(masterGain(project), this.ctx.currentTime, 0.015);
  }

  /** Whether what goes through from now on is part of what is measured: only a play at normal speed is. */
  count(on: boolean): void {
    if (on === this.counting) return;
    this.counting = on;
    this.tell({ counting: on });
  }

  dispose(): void {
    this.disposed = true;
    this.input.disconnect();
    this.node?.disconnect();
    this.monitor.disconnect();
  }
}

const latencies = new Map<number, number>();

/** The seconds a `MasterChain` holds the sound back at a sample rate. */
function latencyAt(rate: number): number {
  let latency = latencies.get(rate);
  if (latency === undefined) latencies.set(rate, (latency = new MasterChain(rate).latency / rate));
  return latency;
}
