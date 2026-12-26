/**
 * The mix of an export on its way through the master: the project's fader and the limiter, as a
 * preview has them (`master.ts`), sample for sample.
 */
import { MasterChain, type Project } from '@tandem/core';
import { masterGain } from './master';

/**
 * Passes a mix that is rendered in chunks through one master, which goes on from chunk to chunk.
 *
 * The limiter holds the sound back for the few milliseconds it looks ahead. That is made up for here:
 * the first chunk that comes out is shorter by as much and the last one longer, so that all of them
 * together are as long as the mix, and every sample lies where it lay in it.
 */
export class Mastering {
  private readonly chain: MasterChain;
  private readonly gain: number;
  /** Samples still to be left out at the front. */
  private late: number;

  constructor(
    project: Project,
    private readonly sampleRate: number,
  ) {
    const { limiter, ceiling } = project.settings;
    this.chain = new MasterChain(sampleRate);
    this.chain.set({ limiter, ceilingDb: ceiling });
    this.late = this.chain.latency;
    this.gain = masterGain(project);
  }

  /** The next chunk of the mix, in stereo. `last` when none follows. Null when nothing comes out for it yet. */
  pass(mix: AudioBuffer, last: boolean): AudioBuffer | null {
    const planes = [0, 1].map((c) => {
      const plane = new Float32Array(mix.length + (last ? this.chain.latency : 0));
      plane.set(mix.getChannelData(c));
      if (this.gain !== 1) for (let i = 0; i < mix.length; i++) plane[i] *= this.gain;
      return plane;
    });
    this.chain.process(planes);
    const skip = Math.min(this.late, planes[0].length);
    this.late -= skip;
    const length = planes[0].length - skip;
    if (!length) return null;
    const out = new AudioBuffer({ numberOfChannels: 2, length, sampleRate: this.sampleRate });
    planes.forEach((plane, c) => out.copyToChannel(plane.subarray(skip), c));
    return out;
  }
}
