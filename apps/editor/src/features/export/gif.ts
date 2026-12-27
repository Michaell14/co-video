/** What the export dialog has to say and to ask of a GIF: how large it is, in both senses, and how long. */
import { useEffect, useState } from 'react';
import type { MediaResolver, GifFilm } from '@tandem/engine';
import { GIF_RATE, GIF_SECONDS, measureGif } from '@tandem/engine';
import type { Fps, Project } from '@tandem/core';

/** The sizes there are, by the longer side: a GIF that stands upright is not to be the larger file for it. */
export const GIF_SIDES = [320, 480, 640] as const;
export type GifSide = (typeof GIF_SIDES)[number];

/** The size of the picture. A project that is smaller than that is not made larger. */
export function gifSize(
  p: { width: number; height: number },
  side: number,
): { width: number; height: number } {
  const scale = Math.min(1, side / Math.max(p.width, p.height));
  return {
    width: Math.max(2, Math.round(p.width * scale)),
    height: Math.max(2, Math.round(p.height * scale)),
  };
}

/** Fifteen pictures a second, or as many as the project has. */
export const gifRate = (p: Fps): Fps =>
  p.fpsNum / p.fpsDen > GIF_RATE ? { fpsNum: GIF_RATE, fpsDen: 1 } : { fpsNum: p.fpsNum, fpsDen: p.fpsDen };

/** Whether this many seconds are more than a GIF is made of. What a frame is too long is let pass. */
export const gifTooLong = (seconds: number, p: Fps): boolean => seconds > GIF_SECONDS + p.fpsDen / p.fpsNum;

/** What such a file is good for. */
export const GIF_SAYS =
  'A GIF plays by itself, over and over, in chats, documents and on websites. It has no sound and fewer colours.';

/** From here on it is said that others will not take it: a chat lets through about this much. */
const HEAVY = 16 * 1024 * 1024;

export const gifHeavy = (bytes: number | null): boolean => bytes !== null && bytes > HEAVY;

/** The project has to rest for so long before it is measured anew. */
const REST_MS = 400;

/**
 * How many bytes the GIF will have, or null while that is being worked out. It is worked out when the
 * GIF is chosen, and again when something of it has changed; a change of the film alone leaves the last
 * answer standing until the new one is there. `film` is null when there is nothing to be measured.
 */
export function useGifBytes(
  project: Project,
  resolver: () => MediaResolver,
  film: GifFilm | null,
): number | null | 'unknown' {
  const [last, setLast] = useState<{ key: string; bytes: number | 'unknown' } | null>(null);
  const key = film && `${film.width}x${film.height}|${film.from}|${film.to}|${film.fps}`;
  useEffect(() => {
    if (!film || !key) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      const bytes = await measureGif(project, resolver(), film, ctrl.signal).catch(() => 'unknown' as const);
      if (!ctrl.signal.aborted) setLast({ key, bytes });
    }, REST_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
    // `key` says all of `film`.
  }, [project, key]);
  return key && last?.key === key ? last.bytes : null;
}
