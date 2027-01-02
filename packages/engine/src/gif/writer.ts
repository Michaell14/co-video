/** Writes a GIF, picture by picture: a head with the colours, the pictures with what changes in them, an end. */
import { Bytes } from './bytes';
import { Drawer, SAME } from './dither';
import { pack } from './lzw';
import type { Palette } from './palette';

/** The longest a picture can stand, in hundredths of a second. */
const LONGEST = 0xffff;

export class GifWriter {
  private readonly out = new Bytes();
  private readonly drawer: Drawer;
  /** The picture that waits to be written: how long it stands is known when the next one changes something. */
  private waiting: { part: NonNullable<ReturnType<Drawer['draw']>>; stands: number } | null = null;

  constructor(
    private readonly width: number,
    height: number,
    palette: Palette,
  ) {
    const { out } = this;
    this.drawer = new Drawer(palette, width, height);
    out.text('GIF89a');
    out.u16(width);
    out.u16(height);
    // One palette of 256 colours for all pictures, eight bits of each part.
    out.u8(0xf7);
    out.u8(0);
    out.u8(0);
    const colours = new Uint8Array(256 * 3);
    colours.set(palette.subarray(0, SAME * 3));
    out.bytes(colours);
    // Round and round, for ever.
    out.bytes(Uint8Array.of(0x21, 0xff, 11));
    out.text('NETSCAPE2.0');
    out.bytes(Uint8Array.of(3, 1, 0, 0, 0));
  }

  /** What has been written so far. */
  get length(): number {
    return this.out.length;
  }

  /** The next picture, and how long it stands in hundredths of a second. */
  add(pixels: Uint8Array, stands: number): void {
    const part = this.drawer.draw(pixels);
    if (!part && this.waiting && this.waiting.stands + stands <= LONGEST) {
      this.waiting.stands += stands;
      return;
    }
    this.flush();
    // One pixel that stays as it was, for a time to stand on.
    this.waiting = { part: part ?? { numbers: Uint8Array.of(SAME), x: 0, y: 0, w: 1, h: 1 }, stands };
  }

  /** Write the picture that waits. */
  flush(): void {
    if (!this.waiting) return;
    const { out } = this;
    const { part, stands } = this.waiting;
    this.waiting = null;
    // It stays when the next one comes over it, and the pixels with the number `SAME` are seen through.
    out.bytes(Uint8Array.of(0x21, 0xf9, 4, 0x05));
    out.u16(stands);
    out.u8(SAME);
    out.u8(0);
    out.u8(0x2c);
    out.u16(part.x);
    out.u16(part.y);
    out.u16(part.w);
    out.u16(part.h);
    out.u8(0);
    pack(part.numbers, out);
  }

  /** The finished file. */
  end(): Uint8Array<ArrayBuffer> {
    this.flush();
    this.out.u8(0x3b);
    return this.out.all();
  }
}
