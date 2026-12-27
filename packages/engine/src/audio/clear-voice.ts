/** What Clear voice has to do with a recording, for whoever shows it: read off the print of its noise, and in words. */
import { type NoisePlace, type NoisePrint, looks, steadyOf } from './noise';

/** What is behind the voice in a stretch of a file. */
export interface NoiseFound {
  /**
   * `steady` goes down as far as the strength says, and of `partly` what is steady in it. `changing` is
   * music, people, cars: it stays as it is. `none` is so quiet that there is nothing to do.
   */
  kind: 'steady' | 'partly' | 'changing' | 'none';
  /** The mains whose hum is in it, which is taken out from under the voice as well. */
  hum: 50 | 60 | null;
  /** Nobody ever stops talking, so that the noise was never heard alone. Less of it goes then. */
  guessed: boolean;
}

/** A noise this quiet (dB below full scale) nobody hears beside a voice. */
const QUIET = -70;
/** Steadier than the one it goes down, less steady than the other it stays (see `steadyOf`). */
const STEADY = 0.6;
const CHANGING = 0.2;
/** Overtones of the mains that are looked for, how far off they may be (hertz, of the first), and how many there are at the least. */
const OVERTONES = 12;
const OFF = 0.2;
const LEAST_TONES = 2;

/** How loud a noise is: the mean square of it, in the loudest channel. */
function powerOf({ levels, tones }: NoisePlace, size: number): number {
  return Math.max(
    ...levels.map((level, c) => {
      let sum = 0;
      for (const power of level) sum += power;
      // A sine of height 1 has the power of a half, and stands as high as half of the window adds up to.
      const hum = tones.reduce((all, { amps }) => all + ((amps[c] * Math.PI) / size) ** 2 / 2, 0);
      return (4 * sum) / size ** 2 + hum;
    }),
  );
}

/** The mains that most of the tones of some places are overtones of. */
function humOf(places: readonly NoisePlace[]): 50 | 60 | null {
  const count = (mains: number): number =>
    Math.max(
      ...places.map(
        ({ tones }) =>
          new Set(
            tones
              .map(({ hz }) => [hz, Math.round(hz / mains)])
              .filter(([hz, k]) => k >= 1 && k <= OVERTONES && Math.abs(hz / k - mains) < OFF)
              .map(([, k]) => k),
          ).size,
      ),
    );
  const [fifty, sixty] = [count(50), count(60)];
  if (Math.max(fifty, sixty) < LEAST_TONES) return null;
  return fifty >= sixty ? 50 : 60;
}

/** What is behind the voice between two seconds of the file that `print` is of: what a clip plays of it. */
export function noiseFound(print: NoisePrint, from = 0, to = Infinity): NoiseFound {
  const { places, guessed, rate } = print;
  let near = places.filter(({ at }) => at >= from && at <= to);
  // Between two prints both count, and behind the last one that one.
  if (!near.length) {
    const after = places.findIndex(({ at }) => at > to);
    near = places.slice(
      Math.max(0, (after < 0 ? places.length : after) - 1),
      after < 0 ? undefined : after + 1,
    );
  }
  if (!near.length) return { kind: 'none', hum: null, guessed: false };
  const { size } = looks(rate);
  const power = Math.max(...near.map((place) => powerOf(place, size)));
  if (10 * Math.log10(power + 1e-30) < QUIET) return { kind: 'none', hum: null, guessed };
  const steady = near.reduce((sum, place) => sum + steadyOf(place), 0) / near.length;
  const kind = steady >= STEADY ? 'steady' : steady > CHANGING ? 'partly' : 'changing';
  return { kind, hum: humOf(near), guessed };
}

/** The same in words, for the place where the strength is set. */
export function clearVoiceWords({ kind, hum, guessed }: NoiseFound): string {
  if (kind === 'none') return 'There is hardly any noise in this clip.';
  const takes = hum ? `Takes out the ${hum} Hz hum` : null;
  if (kind === 'changing')
    return `${takes ? `${takes}. ` : ''}What is heard behind the voice comes and goes, like music, people or cars. That stays as it is.`;
  const goes =
    kind === 'steady'
      ? takes
        ? `${takes} and turns down the steady noise.`
        : 'Turns down the steady noise in this clip.'
      : `${takes ? `${takes} and turns` : 'Turns'} down what is steady in the noise. What comes and goes stays.`;
  return guessed ? `${goes} It helps less here, because nobody pauses.` : goes;
}
