/**
 * Which parts of a file's picture are known to be missing.
 *
 * Damage is found where the picture is decoded, by whichever clip shows that part of the file first.
 * But it is the file that is damaged, so it is kept for the file: every clip that plays the same
 * stretch, cut and moved as it may be, is without it. The decoders of a preview write here what they
 * find, and take it back when a frame turns out to decode after all: a decoder can also have been
 * taken away from the page, or have stopped for reasons of its own.
 */
export interface PictureLoss {
  /**
   * Seconds into the file, counted as clips count them (0 is its first picture): from where on
   * there is none, and where it is back, which is at a key frame. `Infinity` when it does not come
   * back, or has not been found to.
   */
  from: number;
  to: number;
  /** What the decoder said, in one line: see `describeCause`. */
  cause?: string;
  /** The file has been cut off: it ends at `from`, and what should follow is not in it. */
  cut?: true;
}

const EPS = 1e-3;

export class PictureLosses {
  /** Told of every change, with the asset it is about. */
  onChange: ((assetId: string) => void) | null = null;
  /** Per asset, in the order of the file; no two of them touch. */
  private readonly known = new Map<string, readonly PictureLoss[]>();

  of(assetId: string): readonly PictureLoss[] {
    return this.known.get(assetId) ?? [];
  }

  private set(assetId: string, losses: readonly PictureLoss[]): void {
    if (losses.length) this.known.set(assetId, losses);
    else this.known.delete(assetId);
    this.onChange?.(assetId);
  }

  /** `loss` was found. What is known of the same part of the file is joined with it. */
  lose(assetId: string, loss: PictureLoss): void {
    const before = this.of(assetId);
    if (before.some((l) => l.from <= loss.from + EPS && l.to >= loss.to - EPS && l.cut === loss.cut)) return;
    let all = loss;
    const apart: PictureLoss[] = [];
    for (const l of before) {
      if (l.to < loss.from - EPS || l.from > loss.to + EPS) apart.push(l);
      // Of two that touch the first says more: what the decoder said when it was still working.
      else {
        const first = l.from <= all.from ? l : all;
        all = { ...first, from: first.from, to: Math.max(l.to, all.to) };
      }
    }
    this.set(
      assetId,
      [...apart, all].sort((a, b) => a.from - b.from),
    );
  }

  /** The picture that is up from `from` to `to` did decode: it is not missing, whatever was found before. */
  shown(assetId: string, from: number, to: number): void {
    const before = this.known.get(assetId);
    const at = before?.findIndex((l) => from >= l.from - EPS && from < l.to - EPS) ?? -1;
    if (!before || at < 0) return;
    const l = before[at];
    // Decoding runs forwards. Where it comes from in front the stretch gives way from its beginning,
    // and where it has started inside, what lies before that place is as unknown as it was.
    const left = from <= l.from + EPS ? { ...l, from: to } : { ...l, to: from };
    this.set(assetId, [
      ...before.slice(0, at),
      ...(left.to - left.from > EPS ? [left] : []),
      ...before.slice(at + 1),
    ]);
  }

  /** The asset has another file now, or the file is asked for anew. */
  forget(assetId: string): void {
    if (this.known.has(assetId)) this.set(assetId, []);
  }
}
