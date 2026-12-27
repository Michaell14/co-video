/** The packing of a GIF: LZW with codes that grow from nine bits to twelve, in blocks of 255 bytes. */
import type { Bytes } from './bytes';

/** Bits of a colour's number: every picture here goes by a palette of 256. */
const DEPTH = 8;
const CLEAR = 1 << DEPTH;
const END = CLEAR + 1;
/** The most codes there are. When all are taken the list is begun anew. */
const FULL = 4096;
const SLOTS = 1 << 14;

/** The list of what has been met, as a table to look in. One serves all pictures. */
const keys = new Int32Array(SLOTS);
const codes = new Uint16Array(SLOTS);

/** Write `pixels`, the numbers of colours row by row, as the picture data of one frame. */
export function pack(pixels: Uint8Array, to: Bytes): void {
  to.u8(DEPTH);
  const block = new Uint8Array(255);
  let filled = 0;
  let bits = 0;
  let held = 0;
  let size = DEPTH + 1;
  let next = END + 1;

  const flush = (): void => {
    if (!filled) return;
    to.u8(filled);
    to.bytes(block.subarray(0, filled));
    filled = 0;
  };
  const put = (code: number): void => {
    held |= code << bits;
    bits += size;
    while (bits >= 8) {
      block[filled++] = held & 255;
      held >>>= 8;
      bits -= 8;
      if (filled === 255) flush();
    }
  };

  keys.fill(-1);
  put(CLEAR);
  let run = pixels[0];
  for (let i = 1; i < pixels.length; i++) {
    const pixel = pixels[i];
    const key = (run << DEPTH) | pixel;
    let slot = (key * 40503) & (SLOTS - 1);
    while (keys[slot] !== key && keys[slot] !== -1) slot = (slot + 1) & (SLOTS - 1);
    if (keys[slot] === key) {
      run = codes[slot];
      continue;
    }
    put(run);
    run = pixel;
    if (next === FULL) {
      put(CLEAR);
      keys.fill(-1);
      size = DEPTH + 1;
      next = END + 1;
      continue;
    }
    keys[slot] = key;
    codes[slot] = next;
    // Whoever reads is one code behind: the codes grow when the last one does not fit any more.
    if (next++ === 1 << size) size++;
  }
  if (pixels.length) put(run);
  // The reader has put one more on its list by now, and may take the end for a longer code.
  if (next === 1 << size && size < 12) size++;
  put(END);
  if (bits > 0) block[filled++] = held & 255;
  flush();
  to.u8(0);
}
