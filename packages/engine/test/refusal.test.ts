import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { probeFile } from '../src/media/library';
import { Refusal, sniff } from '../src/media/refusal';
import { isVector, svgSize } from '../src/media/stills';

const fixture = (name: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(readFileSync(new URL(`../../../e2e/fixtures/${name}`, import.meta.url)));

const bytes = (...parts: (string | number[])[]): Uint8Array<ArrayBuffer> =>
  new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? Array.from(p, (c) => c.charCodeAt(0)) : p)));

/** The box an ISO file begins with. */
const ftyp = (...brands: string[]): Uint8Array<ArrayBuffer> =>
  bytes([0, 0, 0, 16 + 4 * (brands.length - 1)], 'ftyp', brands[0], [0, 0, 0, 0], ...brands.slice(1));

const said = async (name: string, content: BlobPart, type = ''): Promise<string | null> =>
  sniff(new File([content], name, { type })).catch((err: unknown) => {
    if (!(err instanceof Refusal)) throw err;
    expect(err.file).toBe(name);
    return [err.kind, err.format].filter(Boolean).join(': ');
  });

describe('sniff', () => {
  it('knows a photo of an iPhone by what is in it, by its name, and by what the system calls it', async () => {
    const heic = 'picture-format: HEIC';
    expect(await said('IMG_0001.HEIC', ftyp('heic', 'mif1', 'heic'))).toBe(heic);
    expect(await said('IMG_0002.jpg', ftyp('mif1', 'mif1', 'heic'), 'image/jpeg')).toBe(heic);
    expect(await said('IMG_0003.heif', 'cut off or damaged')).toBe(heic);
    expect(await said('photo', 'who knows', 'image/heic')).toBe(heic);
    // Made a JPEG by whoever sent it on, under the name it had.
    expect(await said('IMG_0004.HEIC', bytes([0xff, 0xd8, 0xff, 0xe0]), 'image/heic')).toBe('image');
    // Its sibling, which browsers do open, can say that it is of the same family.
    expect(await said('a.avif', ftyp('avif', 'mif1', 'miaf'))).toBe('image');
    expect(await said('b.avif', ftyp('mif1', 'avif', 'mif1'))).not.toBe(heic);
    expect(await said('c.avif', ftyp('avif', 'heic'))).toBe('image');
  });

  it('knows formats that browsers do not open, under whatever name', async () => {
    expect(await said('holiday.avi', bytes('RIFF', [0, 0, 0, 0], 'AVI LIST'))).toBe('video-format: AVI');
    expect(await said('holiday.mp4', bytes('RIFF', [0, 0, 0, 0], 'AVI LIST'), 'video/mp4')).toBe(
      'video-format: AVI',
    );
    expect(await said('old.avi', 'cut off')).toBe('video-format: AVI');
    const asf = bytes([0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11]);
    expect(await said('clip.wmv', asf)).toBe('video-format: Windows Media');
    expect(await said('disc.vob', bytes([0, 0, 1, 0xba]))).toBe('video-format: MPEG');
    expect(await said('song.aif', 'cut off')).toBe('sound-format: AIFF');
    expect(await said('song', bytes('FORM', [0, 0, 0, 0], 'AIFC'))).toBe('sound-format: AIFF');
    const tiff = bytes([0x49, 0x49, 0x2a, 0]);
    expect(await said('scan.tif', tiff)).toBe('picture-format: TIFF');
    expect(await said('DSC_0042.NEF', tiff)).toBe('picture-format: camera raw');
    expect(await said('IMG_0042', ftyp('crx ', 'crx ', 'isom'))).toBe('picture-format: camera raw');
    // What a camera calls a transport stream is no matter: it opens.
    expect(await said('tv.mpg', fixture('offset.mpegts'))).toBe('video');
  });

  it('knows what opens by its first bytes, and leaves the rest to its name', async () => {
    expect(await said('download', fixture('testsrc.mp4'))).toBe('video');
    expect(await said('download', fixture('testsrc.webm'))).toBe('video');
    expect(await said('download', fixture('tone.ogg'))).toBe('video');
    expect(await said('download', fixture('green.png'))).toBe('image');
    expect(await said('drawing.svg', '<svg/>')).toBeNull();
    expect(await said('notes.txt', 'Buy milk')).toBeNull();
  });

  it('tells a file with nothing in it from one that cannot be read', async () => {
    expect(await said('a.mp4', '')).toBe('empty');
    for (const size of [0, 10]) {
      const gone = new File([new Uint8Array(size)], 'folder');
      const refuse = () => Promise.reject(new DOMException('gone', 'NotFoundError'));
      // The first bytes of a folder are none, and that is no error.
      if (size) gone.slice = () => Object.assign(new Blob(), { arrayBuffer: refuse });
      gone.arrayBuffer = refuse;
      await expect(sniff(gone)).rejects.toMatchObject({ kind: 'unread' });
    }
  });
});

describe('probeFile', () => {
  const refused = async (name: string, content: BlobPart, type = ''): Promise<string> =>
    probeFile(new File([content], name, { type })).then(
      () => 'taken',
      (err: Error) => err.message,
    );

  it('names the file and says what is wrong with it', async () => {
    expect(await refused('notes.txt', 'Buy milk', 'text/plain')).toBe(
      '“notes.txt” is not a supported media type.',
    );
    expect(await refused('a.mp4', new Uint8Array(5000), 'video/mp4')).toBe(
      '“a.mp4” is damaged or not a media file.',
    );
    expect(await refused('old.avi', 'RIFF....AVI ')).toBe(
      '“old.avi” is in a video format that browsers cannot open (AVI).',
    );
    // Pictures are opened by the browser, which there is none of here: damaged, for all that is known.
    expect(await refused('IMG_0003.jpg', 'nothing like it', 'image/jpeg')).toBe(
      '“IMG_0003.jpg” is damaged or not a media file.',
    );
  });

  it('says of a film without its index that the end is missing', async () => {
    // Its index lies behind the pictures, as cameras write it.
    const large = fixture('large.mp4');
    expect(await refused('take.mp4', large.slice(0, large.length / 2))).toBe(
      '“take.mp4” is incomplete, and cannot be opened without the end of it.',
    );
    // Nor is one of any use that has its index in front and nothing of what is in it.
    const film = fixture('testsrc.mp4');
    const pictures = Buffer.from(film).indexOf('mdat') + 4;
    expect(await refused('copy.mp4', film.slice(0, pictures + 100))).toBe(
      '“copy.mp4” is incomplete, and cannot be opened without the end of it.',
    );
  });

  it('notes on the asset where the picture and the sound of a file end that was cut off', async () => {
    const whole = await probeFile(new File([fixture('testsrc.mp4')], 'a.mp4'));
    expect(whole.asset).not.toHaveProperty('videoEnds');
    expect(whole.asset).not.toHaveProperty('audioEnds');
    const film = fixture('testsrc.mp4');
    const { asset } = await probeFile(new File([film.slice(0, film.length / 2)], 'a.mp4'));
    expect(asset.duration).toBeCloseTo(whole.asset.duration, 3);
    expect(asset.videoEnds).toBeGreaterThan(1.5);
    expect(asset.videoEnds).toBeLessThan(2.5);
    expect(asset.audioEnds).toBeGreaterThan(1.5);
    expect(asset.audioEnds).toBeLessThan(2.5);
  });
});

describe('a look', () => {
  const why = (content: BlobPart): Promise<string> =>
    probeFile(new File([content], 'grade.cube')).then(
      ({ asset }) => asset.kind,
      (err: Refusal) => err.kind,
    );
  it('is taken only with the table in it that it is used by', async () => {
    expect(await why(fixture('warm.cube'))).toBe('lut');
    expect(await why('LUT_1D_SIZE 2\n0 0 0\n1 1 1\n')).toBe('look');
    expect(await why('LUT_3D_SIZE 2\n0 0 0\n')).toBe('look');
    expect(await why('')).toBe('empty');
  });
});

describe('the size of a drawing', () => {
  it('is the one it gives, in any unit', () => {
    expect(svgSize('200', '100px', null)).toEqual({ width: 200, height: 100 });
    expect(svgSize('1in', '2.54cm', '0 0 5 9')).toEqual({ width: 96, height: 96 });
  });
  it('is that of its box where it gives none, or one that depends on the page', () => {
    expect(svgSize(null, null, '0 0 24 12')).toEqual({ width: 24, height: 12 });
    expect(svgSize('100%', '100%', '-5,-5,640,360')).toEqual({ width: 640, height: 360 });
    expect(svgSize('100', null, '0 0 40 20')).toEqual({ width: 100, height: 50 });
    expect(svgSize(null, '100', '0 0 40 20')).toEqual({ width: 200, height: 100 });
  });
  it('is what a page gives a drawing that says nothing', () => {
    expect(svgSize(null, null, null)).toEqual({ width: 300, height: 150 });
    expect(svgSize('0', 'auto', 'none')).toEqual({ width: 300, height: 150 });
  });
  it('is known to grow with what it is shown at, by its type or its name', () => {
    expect(isVector({ name: 'logo', mime: 'image/svg+xml' })).toBe(true);
    expect(isVector({ name: 'Logo.SVG', mime: '' })).toBe(true);
    expect(isVector({ name: 'logo.png', mime: 'image/png' })).toBe(false);
  });
});
