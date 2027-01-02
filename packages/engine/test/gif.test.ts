import { describe, expect, it } from 'vitest';
import { Bytes } from '../src/gif/bytes';
import { Drawer, pattern, SAME } from '../src/gif/dither';
import { GifHands, type Weight } from '../src/gif/hands';
import { pack } from '../src/gif/lzw';
import { gifClock, gifLooks, gifLooksBetween, gifSign } from '../src/gif/maker';
import { Colours, MOST, nearest } from '../src/gif/palette';
import { GifWriter } from '../src/gif/writer';

// ─────────────────────────────────────────── a reader, written from the standard ──

/** The numbers that picture data stands for. It throws where a reader would lose the thread. */
function unpack(data: Uint8Array, depth: number): number[] {
  const clear = 1 << depth;
  let [size, held, bits, before] = [depth + 1, 0, 0, -1];
  let list: number[][] = [];
  const begin = () => {
    list = Array.from({ length: clear + 2 }, (_, i) => (i < clear ? [i] : []));
    size = depth + 1;
    before = -1;
  };
  begin();
  const out: number[] = [];
  for (const byte of data) {
    held |= byte << bits;
    bits += 8;
    while (bits >= size) {
      const code = held & ((1 << size) - 1);
      held >>>= size;
      bits -= size;
      if (code === clear) begin();
      else if (code === clear + 1) return out;
      else {
        if (code > list.length || (code === list.length && before < 0)) throw new Error(`code ${code}?`);
        const run = code < list.length ? list[code] : [...list[before], list[before][0]];
        for (const n of run) out.push(n);
        if (before >= 0 && list.length < 4096) list.push([...list[before], run[0]]);
        if (list.length === 1 << size && size < 12) size++;
        before = code;
      }
    }
  }
  throw new Error('no end');
}

interface Read {
  width: number;
  height: number;
  loops: number | null;
  /** The whole picture after each frame, three bytes for each pixel, and how long it stands. */
  frames: { pixels: Uint8Array; stands: number; w: number; h: number }[];
}

function readGif(file: Uint8Array): Read {
  let at = 0;
  const u8 = () => file[at++];
  const u16 = () => u8() | (u8() << 8);
  const blocks = () => {
    const parts: number[] = [];
    for (let n = u8(); n; n = u8()) for (let i = 0; i < n; i++) parts.push(u8());
    return Uint8Array.from(parts);
  };
  expect(new TextDecoder().decode(file.subarray(0, 6))).toBe('GIF89a');
  at = 6;
  const [width, height] = [u16(), u16()];
  expect(u8()).toBe(0xf7);
  at += 2;
  const palette = file.subarray(at, (at += 768));
  const canvas = new Uint8Array(width * height * 3);
  const frames: Read['frames'] = [];
  let loops: number | null = null;
  let [stands, through] = [0, -1];
  for (;;) {
    const kind = u8();
    if (kind === 0x3b) break;
    if (kind === 0x21) {
      const what = u8();
      const data = blocks();
      if (what === 0xff) loops = data[12] | (data[13] << 8);
      if (what === 0xf9) {
        // The picture stays under the next one.
        expect((data[0] >> 2) & 7).toBe(1);
        stands = data[1] | (data[2] << 8);
        through = data[0] & 1 ? data[3] : -1;
      }
      continue;
    }
    expect(kind).toBe(0x2c);
    const [x, y, w, h] = [u16(), u16(), u16(), u16()];
    expect(u8()).toBe(0);
    const depth = u8();
    const numbers = unpack(blocks(), depth);
    expect(numbers.length).toBe(w * h);
    numbers.forEach((n, i) => {
      if (n === through) return;
      const to = ((y + Math.floor(i / w)) * width + x + (i % w)) * 3;
      canvas.set(palette.subarray(n * 3, n * 3 + 3), to);
    });
    frames.push({ pixels: canvas.slice(), stands, w, h });
  }
  expect(at).toBe(file.length);
  return { width, height, loops, frames };
}

// ──────────────────────────────────────────────────────────────── the parts ──

/** A picture made of what `at` says of each pixel. */
function picture(w: number, h: number, at: (x: number, y: number) => number[]): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.set([...at(x, y), 255], (y * w + x) * 4);
  return out;
}

/** The mean of a square of the picture: what the eye sees of it from further away. */
function mean(pixels: Uint8Array, w: number, x0: number, y0: number, side: number, step: number): number[] {
  const sum = [0, 0, 0];
  for (let y = y0; y < y0 + side; y++)
    for (let x = x0; x < x0 + side; x++) for (let c = 0; c < 3; c++) sum[c] += pixels[(y * w + x) * step + c];
  return sum.map((v) => v / side / side);
}

describe('the packing', () => {
  const roundTrip = (pixels: Uint8Array): number => {
    const to = new Bytes();
    pack(pixels, to);
    const all = to.all();
    expect(all[0]).toBe(8);
    const data: number[] = [];
    let at = 1;
    for (let n = all[at++]; n; n = all[at++]) for (let i = 0; i < n; i++) data.push(all[at++]);
    expect(at).toBe(all.length);
    expect(Uint8Array.from(unpack(Uint8Array.from(data), 8))).toEqual(pixels);
    return all.length;
  };

  it('gives back every picture as it was, whatever is in it', () => {
    let seed = 7;
    const chance = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    // Every length around the ones at which the codes grow, and enough to begin the list anew.
    for (let n = 1; n < 1100; n++) roundTrip(Uint8Array.from({ length: n }, () => chance() * 256));
    for (const many of [2, 5, 40, 256]) roundTrip(Uint8Array.from({ length: 60_000 }, () => chance() * many));
  });

  it('makes little of what is all the same', () => {
    expect(roundTrip(new Uint8Array(480 * 270).fill(9))).toBeLessThan(900);
  });
});

describe('the colours', () => {
  it('are the ones of the film, when it has no more than there is room for', () => {
    const flag = [
      [200, 16, 46],
      [255, 255, 255],
      [0, 0, 0],
      [0, 122, 61],
    ];
    const colours = new Colours();
    colours.look(picture(40, 40, (x) => flag[Math.floor(x / 10)]));
    const palette = colours.palette();
    const got = Array.from({ length: palette.length / 3 }, (_, i) => [...palette.subarray(i * 3, i * 3 + 3)]);
    expect(got).toHaveLength(4);
    for (const colour of flag) expect(got).toContainEqual(colour);
  });

  it('leave room for the small thing that is unlike the rest', () => {
    const colours = new Colours();
    // A field of greens of all kinds, and one red poppy in it.
    colours.look(
      picture(200, 200, (x, y) => (x < 6 && y < 6 ? [230, 20, 30] : [x / 2, 100 + y / 2, (x + y) / 5])),
    );
    const palette = colours.palette();
    expect(palette.length).toBeLessThanOrEqual(MOST * 3);
    const near = nearest(palette, 230, 20, 30) * 3;
    expect(Math.abs(palette[near] - 230)).toBeLessThan(8);
    expect(Math.abs(palette[near + 1] - 20)).toBeLessThan(8);
  });

  it('take what differs by the noise of the last bit for one', () => {
    const colours = new Colours();
    colours.look(picture(64, 64, (x, y) => [192 - (x % 2), 32 - (y % 2), 64 - ((x + y) % 2)]));
    expect(colours.palette()).toHaveLength(3);
  });

  it('are never none', () => {
    expect(new Colours().palette()).toHaveLength(3);
  });
});

describe('the pattern', () => {
  it('has every share of the pixels once, evenly spread', () => {
    const side = 64;
    const order = pattern(side);
    expect([...order].sort((a, b) => a - b)).toEqual(
      Array.from({ length: side * side }, (_, i) => Math.fround((i + 0.5) / (side * side))),
    );
    // Of any share as many as there should be are in every corner of it.
    for (const share of [0.1, 0.25, 0.5, 0.8])
      for (let y = 0; y < side; y += 16)
        for (let x = 0; x < side; x += 16) {
          let n = 0;
          for (let j = 0; j < 16; j++)
            for (let i = 0; i < 16; i++) if (order[(y + j) * side + x + i] < share) n++;
          expect(Math.abs(n / 256 - share)).toBeLessThan(0.05);
        }
  });
});

describe('a picture in few colours', () => {
  const FOUR = Uint8Array.of(0, 0, 0, 100, 100, 100, 180, 180, 180, 255, 255, 255);

  it('is from further away what it was', () => {
    const w = 128;
    const grey = (x: number) => 20 + x * 1.7;
    const drawer = new Drawer(FOUR, w, 64);
    const { numbers } = drawer.draw(picture(w, 64, (x) => [grey(x), grey(x), grey(x)]))!;
    const shown = Uint8Array.from(numbers, (n) => FOUR[n * 3]);
    for (let x0 = 0; x0 < w; x0 += 16) {
      let [is, was] = [0, 0];
      for (let y = 0; y < 64; y++)
        for (let x = x0; x < x0 + 16; x++) {
          is += shown[y * w + x];
          was += Math.floor(grey(x));
        }
      // The four lie up to a hundred apart. The nearest one alone would be off by as much as fifty.
      expect(Math.abs(is - was) / 1024).toBeLessThan(10);
    }
  });

  it('draws nothing of what stands still, and only the part that changes', () => {
    const drawer = new Drawer(FOUR, 60, 40);
    const wall = (x: number, y: number) => [60 + x, 60 + x, 60 + y];
    expect(drawer.draw(picture(60, 40, wall))).toMatchObject({ x: 0, y: 0, w: 60, h: 40 });
    expect(drawer.draw(picture(60, 40, wall))).toBeNull();
    // The noise of a camera is not a change.
    expect(drawer.draw(picture(60, 40, (x, y) => wall(x, y).map((v) => v + ((x + y) % 3))))).toBeNull();
    const ball = (x: number, y: number) =>
      x >= 20 && x < 26 && y >= 10 && y < 14 ? [255, 255, 255] : wall(x, y);
    const part = drawer.draw(picture(60, 40, ball))!;
    expect(part).toMatchObject({ x: 20, y: 10, w: 6, h: 4 });
    expect([...part.numbers].every((n) => n === 3 || n === SAME)).toBe(true);
  });

  it('follows a change that is too slow for any two pictures to show it', () => {
    const drawer = new Drawer(FOUR, 16, 16);
    const plain = (v: number) => picture(16, 16, () => [v, v, v]);
    drawer.draw(plain(100));
    let last = new Uint8Array(256).fill(1);
    for (let v = 101; v <= 180; v++) {
      const part = drawer.draw(plain(v));
      if (part)
        for (let y = 0; y < part.h; y++)
          for (let x = 0; x < part.w; x++) {
            const n = part.numbers[y * part.w + x];
            if (n !== SAME) last[(part.y + y) * 16 + part.x + x] = n;
          }
    }
    expect([...last].every((n) => n === 2)).toBe(true);
  });
});

// ──────────────────────────────────────────────────────────────── the whole ──

describe('a GIF', () => {
  const [w, h] = [96, 54];
  const film = (i: number) =>
    picture(w, h, (x, y) =>
      Math.hypot(x - 10 - i * 4, y - 27) < 8 ? [250, 240, 60] : [x * 2, 60 + y, 160 - x],
    );
  const rate = 15;
  const made = (pictures: Uint8Array[]) => {
    const hands = new GifHands();
    for (const pixels of pictures) hands.do({ what: 'look', pixels });
    hands.do({ what: 'begin', width: w, height: h });
    pictures.forEach((pixels, i) =>
      hands.do({ what: 'add', pixels, stands: gifClock(i + 1, rate) - gifClock(i, rate) }),
    );
    return hands.do({ what: 'end' }) as Uint8Array;
  };

  it('is read as what was put in, picture by picture, and goes round for ever', () => {
    const pictures = Array.from({ length: 15 }, (_, i) => film(i));
    const read = readGif(made(pictures));
    expect(read).toMatchObject({ width: w, height: h, loops: 0 });
    expect(read.frames).toHaveLength(15);
    expect(read.frames.reduce((sum, f) => sum + f.stands, 0)).toBe(100);
    read.frames.forEach(({ pixels }, i) => {
      for (let y = 0; y + 6 <= h; y += 6)
        for (let x = 0; x + 6 <= w; x += 6) {
          const [is, was] = [mean(pixels, w, x, y, 6, 3), mean(pictures[i], w, x, y, 6, 4)];
          for (let c = 0; c < 3; c++) expect(Math.abs(is[c] - was[c]), `${i}: ${x},${y}`).toBeLessThan(12);
        }
    });
    // Only where the ball is and was is anything drawn after the first.
    for (const { w: part } of read.frames.slice(1)) expect(part).toBeLessThan(40);
  });

  it('writes a picture that stands once, for as long as it stands', () => {
    const still = film(3);
    const read = readGif(made([...Array.from({ length: 9 }, () => still), film(4)]));
    expect(read.frames.map((f) => f.stands)).toEqual([60, 7]);
  });

  it('that never moves is one picture of the whole length', () => {
    expect(readGif(made(Array.from({ length: 450 }, () => film(0)))).frames.map((f) => f.stands)).toEqual([
      3000,
    ]);
  });

  it('is measured beforehand by a few of its pictures', () => {
    const run = (from: number) => [film(from), film(from + 1), film(from + 2)];
    const weight = new GifHands().do({
      what: 'weigh',
      runs: [run(0), run(8)],
      width: w,
      height: h,
    }) as Weight;
    const whole = made(Array.from({ length: 15 }, (_, i) => film(i))).length;
    const told = 800 + weight.first + 14 * weight.next;
    expect(Math.abs(told - whole) / whole).toBeLessThan(0.25);
    expect(weight.first).toBeGreaterThan(weight.next * 2);
  });
});

describe('the clock of a GIF', () => {
  it('counts in hundredths and is never behind', () => {
    const stands = Array.from({ length: 450 }, (_, i) => gifClock(i + 1, 15) - gifClock(i, 15));
    expect(new Set(stands)).toEqual(new Set([6, 7]));
    expect(stands.reduce((a, b) => a + b)).toBe(3000);
  });

  it('chooses the pictures for the colours from all of the film, each once', () => {
    expect(gifLooks(3)).toEqual([0, 1, 2]);
    expect(gifLooks(1)).toEqual([0]);
    const looks = gifLooks(450);
    expect(new Set(looks).size).toBe(62);
    expect([...looks].sort((a, b) => a - b)).toEqual(looks);
    // A film fades in and out, and those are the two darkest pictures there are.
    expect([looks[0], looks.at(-1)]).toEqual([0, 449]);
  });

  it('looks at a fade picture by picture, and at a shot that stands a few times only', () => {
    const [W, H] = [48, 32];
    /** Half a minute of a red wall with a thing that moves past it, and two fades to black a third of a second long. */
    const film = Array.from({ length: 450 }, (_, i) => {
      const light = Math.min(1, ...[103, 301].map((at) => Math.abs(i - at) / 5));
      const pixels = new Uint8Array(W * H * 4);
      for (let p = 0; p < W * H; p++) {
        const thing = Math.abs((p % W) - (i % W)) < 4 && p > W * H * 0.8;
        pixels.set(thing ? [40, 90, 200, 255] : [180, 60 + (p % W), 50, 255], p * 4);
      }
      return pixels.map((v, k) => (k % 4 === 3 ? v : Math.round(v * light)));
    });
    const looks = gifLooks(film.length);
    const more = gifLooksBetween(
      looks,
      looks.map((i) => gifSign(film[i], W, H)),
    );
    expect(more.length).toBeGreaterThan(10);
    expect(more.length).toBeLessThan(40);
    const seen = new Set([...looks, ...more]);
    for (const at of [103, 301])
      for (let i = at - 4; i <= at + 4; i++) expect(seen.has(i), `picture ${i}`).toBe(true);
    // And so it is dark red in the file where it is dark red in the film, and not blue.
    const shade = (most: number[]) => {
      const colours = new Colours();
      for (const i of most) colours.look(film[i]);
      const palette = colours.palette();
      const [r, g, b] = [0, 1, 2].map((c) => film[102][c]);
      const near = nearest(palette, r, g, b);
      return Math.hypot(palette[near * 3] - r, palette[near * 3 + 1] - g, palette[near * 3 + 2] - b);
    };
    expect(shade([...seen])).toBeLessThan(shade(looks));
    expect(shade([...seen])).toBeLessThan(6);
  });
});
