/**
 * Voiceover recording: microphone → 16-bit PCM WAV.
 *
 * PCM is deliberate. A WAV has an exact duration and seeks to the sample, which a browser-recorded
 * WebM (no duration, no cues) does not, and at about 6 MB a minute it is cheap for speech.
 */
import {
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  MediaStreamAudioTrackSource,
  Output,
  WavOutputFormat,
} from 'mediabunny';
import { Capture } from './capture';

const PCM = { codec: 'pcm-s16' } as const;

export class VoiceRecorder {
  /**
   * Called when the capture ends by itself while a take is being recorded: the microphone was
   * unplugged or taken away, or its sound could no longer be written. At most once, and not for a
   * take that has been stopped or thrown away. `take` is what was recorded until then, finished as
   * `stop` finishes one, or null when nothing of it could be kept.
   */
  onError: ((err: Error, take: Blob | null) => void) | null = null;

  private startedAt = performance.now();
  private readonly meter = new Float32Array(1024);
  private done = false;
  private failure: Error | null = null;
  /** The end of a take that is being finished, or is. Null while it runs. */
  private ending: Promise<Blob | null> | null = null;
  /** Resolves once everything the worker has handed over is in the file. */
  private written: Promise<void> = Promise.resolve();

  private constructor(
    private readonly stream: MediaStream,
    private readonly output: Output,
    private readonly target: BufferTarget,
    private readonly ctx: AudioContext | null,
    private readonly analyser: AnalyserNode | null,
    /** Seconds between sound reaching the microphone and it reaching the file. */
    readonly latency: number,
    /** What takes the sound from the microphone; null where the page has to do it. */
    private readonly capture: Capture | null,
  ) {}

  /** Ask for the microphone and start recording. Rejects if access is refused or there is no input. */
  static async start(): Promise<VoiceRecorder> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot record audio.');
    // Voice processing is off: it pumps, gates and band-limits, which is wrong for a recording.
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    let ctx: AudioContext | null = null;
    let capture: Capture | null = null;
    try {
      const [track] = stream.getAudioTracks();
      if (!track) throw new Error('No microphone was found.');
      const target = new BufferTarget();
      const output = new Output({ format: new WavOutputFormat(), target });
      capture = await Capture.open(track);
      const taken = capture && new AudioSampleSource(PCM);
      const source =
        taken ??
        new MediaStreamAudioTrackSource(track as MediaStreamAudioTrack, PCM, { timestampBase: 'zero' });
      output.addAudioTrack(source);

      let analyser: AnalyserNode | null = null;
      try {
        ctx = new AudioContext();
        analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(analyser);
      } catch {
        // No meter is not a reason to refuse to record.
      }
      const latency = Number((track.getSettings() as { latency?: number }).latency ?? 0);
      const recorder = new VoiceRecorder(
        stream,
        output,
        target,
        ctx,
        analyser,
        Number.isFinite(latency) ? Math.min(Math.max(latency, 0), 0.5) : 0,
        capture,
      );
      // None of these stops the take by itself. Left alone, a source that has failed drops
      // everything it is given from then on, and a track that has ended or a worker that broke
      // delivers nothing more: the recording would simply come out short, or empty, without a word.
      const broke = (cause?: unknown): void =>
        recorder.fail(new Error('The recording broke off.', { cause }));
      if (source instanceof MediaStreamAudioTrackSource) source.errorPromise.catch(broke);
      if (capture && taken) {
        let zero: number | null = null;
        capture.onPieces = (pieces) => {
          for (const piece of pieces) {
            const sample = new AudioSample(piece);
            zero ??= sample.timestamp;
            sample.setTimestamp(sample.timestamp - zero);
            recorder.written = recorder.written.then(() => taken.add(sample)).finally(() => sample.close());
          }
          recorder.written.catch(broke);
        };
        capture.onError = broke;
      }
      const gone = (): Error => new Error('The microphone was disconnected.');
      // It may have gone while the worker was made ready, which is told once and not again.
      if (track.readyState === 'ended') throw gone();
      track.addEventListener('ended', () => recorder.fail(gone()));
      await output.start();
      if (recorder.failure) throw recorder.failure;
      capture?.begin();
      recorder.startedAt = performance.now();
      return recorder;
    } catch (err) {
      capture?.close();
      for (const t of stream.getTracks()) t.stop();
      void ctx?.close().catch(() => {});
      throw err;
    }
  }

  /** Seconds recorded so far. */
  elapsed(): number {
    return (performance.now() - this.startedAt) / 1000;
  }

  /** Current input peak, 0…1. */
  level(): number {
    if (!this.analyser || this.done) return 0;
    this.analyser.getFloatTimeDomainData(this.meter);
    let peak = 0;
    for (let i = 0; i < this.meter.length; i++) peak = Math.max(peak, Math.abs(this.meter[i]));
    return Math.min(1, peak);
  }

  private release(): void {
    this.done = true;
    this.capture?.close();
    for (const t of this.stream.getTracks()) t.stop();
    void this.ctx?.close().catch(() => {});
  }

  /** The capture broke while the take was running: finish what there is of it, and hand it over, once. */
  private fail(err: Error): void {
    if (this.done) return;
    this.failure = err;
    this.ending = this.finish().catch(() => null);
    void this.ending.then((take) => this.onError?.(err, take));
  }

  /** End the take and give the microphone back. Null when nothing was recorded. */
  private async finish(): Promise<Blob | null> {
    // From here on the take is being written out: what was captured is kept, whatever comes next.
    this.done = true;
    let unwritten: unknown = null;
    try {
      await this.capture?.end();
      // What could not be written is missing at the end. What was written before that is not lost.
      await this.written.catch((err: unknown) => (unwritten = err));
      await this.output.finalize();
    } catch (err) {
      void this.output.cancel().catch(() => {});
      throw unwritten ?? err;
    } finally {
      this.release();
    }
    return this.recorded ? new Blob([this.recorded], { type: 'audio/wav' }) : null;
  }

  /**
   * Stop and return the finished WAV. Rejects when nothing was recorded or it could not be written.
   * A take that broke off is handed over by `onError` and comes back here as well, for whoever stops
   * it before they have heard of that. With nothing in it, the error given there is the one here.
   */
  async stop(): Promise<Blob> {
    if (this.failure) {
      const take = await this.ending;
      if (!take) throw this.failure;
      return take;
    }
    if (this.done) throw new Error('The recording has already ended.');
    const take = await (this.ending = this.finish());
    if (!take) throw new Error('Nothing was recorded.');
    return take;
  }

  /** The finished file, or null while there is none, or when it is only a header. */
  private get recorded(): ArrayBuffer | null {
    const { buffer } = this.target;
    return buffer && buffer.byteLength > 44 ? buffer : null;
  }

  /** Stop and throw the recording away. */
  async cancel(): Promise<void> {
    if (this.done) return;
    this.release();
    await this.output.cancel().catch(() => {});
  }
}
