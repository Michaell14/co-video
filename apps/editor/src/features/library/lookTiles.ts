/**
 * The pictures on the tiles of the looks: the frame under the playhead, once with every look. One
 * picture of that frame serves them all, and a small stage of its own draws the looks over it, so
 * that the viewer goes on undisturbed.
 */
import { useEffect, useRef, useState } from 'react';
import { getLook, type ID } from '@tandem/core';
import { Compositor, type Player } from '@tandem/engine';
import { usePlayer, useSession } from '../../session/hooks';
import type { Drawn } from './drawQueue';
import { sample } from './fxPreview';

/** The size of a tile's canvas, in pixels. */
export const TILE = { width: 192, height: 108 };
/** How long the playhead and the project have to be at rest before the frame is asked for, in milliseconds. */
const REST = 300;
/** How long after that a frame that was not to be had is asked for again. */
const AGAIN = 250;
/** The brightest a pixel of a picture is that is as good as black. */
const DARK = 24;
/** How long the tiles stay empty when the first frame is slow to come, before they show the sample. */
const PATIENCE = 1000;
/** How long they keep showing another frame while the one that is meant does not come: its file may be gone. */
const LONGEST = 2000;

let stage: { canvas: HTMLCanvasElement; compositor: Compositor } | null = null;

/** Draw `picture` with the look `look`, or as it is with null, onto a tile. */
export function drawLook(picture: ImageData, look: string | null, target: CanvasRenderingContext2D): Drawn {
  const def = look === null ? null : getLook(look);
  if (def === undefined) return 'failed';
  try {
    if (!stage) {
      const canvas = document.createElement('canvas');
      stage = { canvas, compositor: new Compositor(canvas) };
      stage.compositor.setSize(TILE.width, TILE.height);
    }
    if (!stage.compositor.showLook(picture, def)) {
      // Nothing brings a lost context back: the next tile starts over on a new one.
      stage = null;
      return 'lost';
    }
    target.drawImage(stage.canvas, 0, 0);
    return 'drawn';
  } catch {
    // Where there is no graphics card to be had, the tiles still have their names.
    return 'failed';
  }
}

let sampled: ImageData | null = null;
/** The landscape the tiles of the effects are made of, for a frame that shows nothing. */
function samplePicture(): ImageData {
  if (sampled) return sampled;
  const from = sample(0);
  const context = from.getContext('2d') as CanvasRenderingContext2D;
  return (sampled = context.getImageData(0, 0, from.width, from.height));
}

/** Whether a picture is as good as black, as at the start of a film that fades in: all looks are alike on it. */
function dark({ data }: ImageData): boolean {
  for (let i = 0; i < data.length; i += 4)
    if (data[i] > DARK || data[i + 1] > DARK || data[i + 2] > DARK) return false;
  return true;
}

function same(a: ImageData | null, b: ImageData): boolean {
  if (!a || a.width !== b.width || a.height !== b.height) return false;
  const [x, y] = [a, b].map(({ data }) => new Uint32Array(data.buffer, data.byteOffset, data.length / 4));
  return x.every((pixel, i) => pixel === y[i]);
}

/** What the tiles showed last, for the next time the tab is opened. */
const kept = new WeakMap<Player, ImageData>();

/**
 * The frame under the playhead without the look of the clips `bare`: what a look would be put over.
 * With null nothing is there that could take one, and it is a sample. The same picture is the same
 * object, so the tiles are drawn anew only when there is something else to see. While the film plays
 * they keep what they show. Null for a moment at first, until it is known.
 */
export function useLookPicture(bare: readonly ID[] | null): ImageData | null {
  const session = useSession();
  const player = usePlayer();
  const [picture, setPicture] = useState<ImageData | null>(() => (player && kept.get(player)) ?? null);
  const shown = useRef(picture);
  const key = bare?.join(' ');
  useEffect(() => {
    const show = (next: ImageData): void => {
      if (same(shown.current, next)) return;
      shown.current = next;
      setPicture(next);
    };
    if (key === undefined || !player) {
      show(samplePicture());
      return;
    }
    let here = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let asking = false;
    /** How many frames had been drawn when the project last changed: the change is not in them. */
    let before = -1;
    /** Runs out when the frame does not come: whose file is missing is not shown as another clip. */
    let giving: ReturnType<typeof setTimeout> | undefined;
    const wait = (ms: number): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void ask(), ms);
    };
    const rested = (): void => wait(REST);
    const moved = (): void => {
      clearTimeout(giving);
      giving = undefined;
      rested();
    };
    const changed = (): void => {
      before = player.drawnFrames;
      rested();
    };
    const ask = async (): Promise<void> => {
      timer = null;
      // Both are heard of when they are over.
      if (document.hidden || player.getState().playing) return;
      const drawn = player.drawnFrames;
      if (drawn === before) {
        // The change is still to be drawn. Should nothing come of it, what there is will do.
        before = -1;
        wait(AGAIN);
        return;
      }
      asking = true;
      const next = await player.picture(key.split(' ')).finally(() => (asking = false));
      if (!here) return;
      if (next) {
        clearTimeout(giving);
        giving = undefined;
        const telling = dark(next) ? samplePicture() : next;
        kept.set(player, telling);
        show(telling);
      } else giving ??= setTimeout(() => show(samplePicture()), LONGEST);
      if (player.drawnFrames !== drawn) wait(AGAIN);
    };
    // A picture in the frame can still be on its way, with nothing or the nearest there was in its
    // place meanwhile. It is drawn when it has come.
    const drew = (): void => {
      if (!timer && !asking && !player.getState().playing) wait(AGAIN);
    };
    // The first time there is nothing to wait for.
    wait(shown.current ? REST : 0);
    const patience = setTimeout(() => shown.current ?? show(samplePicture()), PATIENCE);
    const offs = [
      player.onFrame(moved),
      player.onDraw(drew),
      player.subscribe(rested),
      session.store.subscribe(changed),
    ];
    document.addEventListener('visibilitychange', rested);
    return () => {
      here = false;
      if (timer) clearTimeout(timer);
      clearTimeout(patience);
      clearTimeout(giving);
      for (const off of offs) off();
      document.removeEventListener('visibilitychange', rested);
    };
  }, [session, player, key]);
  return picture;
}
