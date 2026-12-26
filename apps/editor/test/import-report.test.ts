import { beforeEach, describe, expect, it } from 'vitest';
import { ASSET_DEFAULTS } from '@tandem/core';
import { Refusal, type RefusalKind } from '@tandem/engine';
import {
  importReports,
  refusalOf,
  reportOf,
  type Flawed,
  type ImportOutcome,
  type Refused,
} from '../src/features/library/importReport';

const FINE = { picture: null, sound: null };
const refused = (file: string, kind: RefusalKind, format: string | null = null): Refused =>
  refusalOf(file, new Refusal(file, kind, format));
const flawed = (over: Partial<Flawed['asset']>, undecodable = { picture: false, sound: false }): Flawed => ({
  asset: { ...ASSET_DEFAULTS, name: 'take.mp4', duration: 20, hasVideo: true, ...over },
  undecodable,
});
const report = (over: Partial<ImportOutcome>, gaps: Parameters<typeof reportOf>[1] = FINE) =>
  reportOf({ total: 1, refused: [], flawed: [], ...over }, gaps);

describe('reportOf', () => {
  it('has nothing to say of an import in which all went well', () => {
    expect(report({ total: 3, flawed: [flawed({}), flawed({}), flawed({})] })).toBeNull();
  });

  it('says how many of how many came in, and names every file that did not, each with its reason', () => {
    const out = report({
      total: 20,
      refused: [
        refused('IMG_0003.jpg', 'damaged'),
        refused('IMG_0009.HEIC', 'picture-format', 'HEIC'),
        refused('old.avi', 'video-format', 'AVI'),
        refused('IMG_0010.HEIC', 'picture-format', 'HEIC'),
      ],
    })!;
    expect(out.title).toBe('16 of 20 files imported');
    expect(out.partly).toBe(true);
    expect(out.flawed).toEqual([]);
    expect(out.refused.map((g) => [g.names, g.what])).toEqual([
      [['IMG_0003.jpg'], 'Damaged, so it cannot be opened.'],
      // Those with the same the matter are named together, where the first of them was.
      [['IMG_0009.HEIC', 'IMG_0010.HEIC'], 'Photos in Apple’s HEIC format, which most browsers cannot open.'],
      [['old.avi'], 'An AVI video, which most browsers cannot open.'],
    ]);
    expect(out.refused[1].advice).toBe(
      'Send them to this device as JPEG. New photos are JPEG if you choose on the iPhone: Settings, Camera, Formats, Most Compatible.',
    );
    expect(out.refused[2].advice).toBe(
      'Convert it to MP4 first, for example with the free program HandBrake.',
    );
  });

  it('says of one format what it says of another only where the same can be done', () => {
    const advice = (kind: RefusalKind, format: string) =>
      report({ refused: [refused('x', kind, format)] })!.refused[0].advice;
    expect(advice('video-format', 'Windows Media')).toContain('MP4');
    expect(advice('sound-format', 'Windows Media')).toBe('Convert it to WAV or MP3 first.');
    expect(advice('picture-format', 'TIFF')).toBe('Convert it to JPEG or PNG first.');
    expect(advice('picture-format', 'camera raw')).toContain('photo program');
    const midi = report({ refused: [refused('x.mid', 'sound-format', 'MIDI')] })!.refused[0];
    expect(midi.what).toBe('A MIDI file, which holds notes and no sound.');
  });

  it('says of each kind what it is and what to do, of one file and of several', () => {
    const said = (kind: Refused['kind'], format: string | null = null) =>
      [1, 2].flatMap((n) => {
        const files = Array.from({ length: n }, (_, i): Refused => ({ file: `${i}`, kind, format }));
        const [{ what, advice }, ...rest] = report({ total: n, refused: files })!.refused;
        expect(rest).toEqual([]);
        return [what, advice];
      });
    expect(said('damaged')).toEqual([
      'Damaged, so it cannot be opened.',
      'Copy it again from where it came from, then import the new copy.',
      'Damaged, so they cannot be opened.',
      'Copy them again from where they came from, then import the new copies.',
    ]);
    expect(said('cut')).toEqual([
      'Incomplete: the end is missing, and it cannot be opened without it.',
      'Copy it again from where it came from, then import the new copy.',
      'Incomplete: the end is missing, and they cannot be opened without it.',
      'Copy them again from where they came from, then import the new copies.',
    ]);
    expect(said('empty').filter((_, i) => i % 2 === 0)).toEqual([
      'Empty: there is nothing in it.',
      'Empty: there is nothing in them.',
    ]);
    expect(said('unread')).toEqual([
      'Cannot be read: it was moved or deleted, or it is a folder.',
      'Choose it again. Of a folder, choose the files in it.',
      'Cannot be read: they were moved or deleted, or they are folders.',
      'Choose them again. Of a folder, choose the files in it.',
    ]);
    expect(said('captions')).toEqual([
      'No captions in it.',
      'Captions work as SRT or VTT files.',
      'No captions in them.',
      'Captions work as SRT or VTT files.',
    ]);
    expect(said('look')).toEqual([
      'No 3D look-up table in it.',
      'Export the look as a 3D .cube file from the program it was made with.',
      'No 3D look-up table in them.',
      'Export the looks as 3D .cube files from the program they were made with.',
    ]);
    expect(said('bare')).toEqual([
      'Neither a picture nor sound in it.',
      null,
      'Neither a picture nor sound in them.',
      null,
    ]);
    expect(said('picture-format', 'camera raw')).toEqual([
      'A camera raw photo, which most browsers cannot open.',
      'Export it as a JPEG from your photo program first.',
      'Camera raw photos, which most browsers cannot open.',
      'Export them as JPEGs from your photo program first.',
    ]);
  });

  it('keeps those apart of which something else is to be said', () => {
    const failed = (file: string, why: string) => refusalOf(file, new Error(why));
    const out = report({
      total: 5,
      refused: [
        refused('a.tif', 'picture-format', 'TIFF'),
        refused('b.heic', 'picture-format', 'HEIC'),
        failed('c.mp4', 'Out of memory.'),
        failed('d.mp4', 'Too many decoders'),
        failed('e.mp4', 'Out of memory.'),
      ],
    })!;
    expect(out.refused.map((g) => g.names.join())).toEqual(['a.tif', 'b.heic', 'c.mp4,e.mp4', 'd.mp4']);
  });

  it('has a heading for each way an import can go', () => {
    const bad = refused('a.jpg', 'damaged');
    const short = flawed({ videoEnds: 10 });
    const title = (over: Partial<ImportOutcome>) => report(over)!.title;
    expect(title({ total: 1, refused: [bad] })).toBe('The file was not imported');
    expect(report({ total: 1, refused: [bad] })!.partly).toBe(false);
    expect(title({ total: 2, refused: [bad, bad] })).toBe('None of the 2 files was imported');
    expect(title({ total: 1, flawed: [short] })).toBe('File imported, with a problem');
    expect(title({ total: 3, flawed: [flawed({}), short, flawed({})] })).toBe(
      '3 files imported, 1 with a problem',
    );
    const silent = flawed({}, { picture: false, sound: true });
    expect(title({ total: 2, flawed: [silent, flawed({})] })).toBe('2 files imported, 1 with a problem');
    expect(title({ total: 4, refused: [bad], flawed: [short] })).toBe('3 of 4 files imported');
    expect(title({ refused: [bad], replacing: 'scene.mp4' })).toBe('“scene.mp4” was not replaced');
    expect(title({ flawed: [short], replacing: 'scene.mp4' })).toBe(
      '“scene.mp4” was replaced, with a problem',
    );
    // Read to the end after the project was left, it names that: the person is somewhere else.
    const left = 'Trip';
    expect(report({ total: 1, refused: [bad] })!.left).toBe(false);
    expect(report({ total: 1, refused: [bad], left })!.left).toBe(true);
    expect(title({ total: 1, refused: [bad], left })).toBe('The file was not imported into “Trip”');
    expect(title({ total: 2, refused: [bad, bad], left })).toBe(
      'None of the 2 files was imported into “Trip”',
    );
    expect(title({ total: 4, refused: [bad], flawed: [short], left })).toBe(
      '3 of 4 files imported into “Trip”',
    );
    expect(title({ total: 1, flawed: [short], left })).toBe('File imported into “Trip”, with a problem');
    expect(title({ total: 2, flawed: [short], left })).toBe('2 files imported into “Trip”, 1 with a problem');
    expect(title({ refused: [bad], replacing: 'scene.mp4', left })).toBe(
      '“scene.mp4” in “Trip” was not replaced',
    );
  });

  it('says of a file that was cut off how much of it is missing, by its picture or its sound', () => {
    const [half] = report({ flawed: [flawed({ videoEnds: 12, audioEnds: 10.1 })] })!.flawed;
    expect(half.names).toEqual(['take.mp4']);
    expect(half.what).toBe('Incomplete: about half of it is missing, from 0:10 on.');
    expect(half.advice).toBe(
      'Clips are marked where it ends. If you have a better copy, choose “Replace media…” from its menu in the media pool.',
    );
    const [both, other] = report({
      total: 3,
      flawed: [
        flawed({ name: 'a.mp4', videoEnds: 10 }),
        flawed({ name: 'b.mp4', audioEnds: 10.2 }),
        flawed({ name: 'c.mp4', audioEnds: 19 }),
      ],
    })!.flawed;
    expect(both.names).toEqual(['a.mp4', 'b.mp4']);
    expect(both.advice).toBe(
      'Clips are marked where they end. If you have a better copy, choose “Replace media…” from the menu of the file in the media pool.',
    );
    expect([other.names, other.what]).toEqual([
      ['c.mp4'],
      'Incomplete: the end of it is missing, from 0:19 on.',
    ]);
  });

  it('names a codec the way people do, once for the files of one camera, and says what to do', () => {
    const none = { picture: true, sound: false };
    const [group, ...rest] = report({
      total: 2,
      flawed: [
        flawed({ name: 'a.mov', videoCodec: 'hvc1.2.4.L120.B0' }, none),
        flawed({ name: 'b.mov', videoCodec: 'hvc1.1.6.L93.B0' }, none),
      ],
    })!.flawed;
    expect(rest).toEqual([]);
    expect(group.names).toEqual(['a.mov', 'b.mov']);
    expect(group.what).toBe('This browser cannot decode the picture of these files (HEVC).');
    expect(group.advice).toMatch(
      /^Convert them to MP4 with H\.264, or open the project in another browser\./,
    );
    // Sound that a browser does not have is another matter than a picture.
    const sound = { picture: false, sound: true };
    const [dolby] = report({ flawed: [flawed({ audioCodec: 'ac-3' }, sound)] })!.flawed;
    expect(dolby.what).toBe('This browser cannot decode the sound of this file (Dolby Digital).');
    expect(dolby.advice).toMatch(/^Convert it to MP4 with AAC sound,/);
    const [alone] = report({ flawed: [flawed({ audioCodec: 'x', hasVideo: false }, sound)] })!.flawed;
    expect(alone.advice).toMatch(/^Convert it to WAV or MP3,/);
  });

  it('sends nobody off to convert a file that is fine, on a page without a decoder', () => {
    const both = flawed({ videoCodec: 'avc1.64001f' }, { picture: true, sound: true });
    const insecure = report({ flawed: [both] }, { picture: 'insecure', sound: 'insecure' })!.flawed[0];
    expect(insecure.what).toBe('This page needs HTTPS to play the picture and the sound of this file.');
    expect(insecure.advice).toBe('Open the editor at an address that begins with https.');
    const absent = report({ flawed: [both] }, { picture: 'absent', sound: 'absent' })!.flawed[0];
    expect(absent.what).not.toContain('H.264');
    expect(absent.advice).not.toContain('Convert');
    // It can have a decoder for the picture and none for sound.
    const silent = flawed({ audioCodec: 'opus' }, { picture: false, sound: true });
    const [half] = report({ flawed: [silent] }, { picture: null, sound: 'absent' })!.flawed;
    expect(half.advice).not.toContain('Convert');
  });

  it('says what went wrong where it was something nobody foresaw', () => {
    const file = refusalOf('x.mp4', new Error('Out of memory.'));
    expect(report({ refused: [file] })!.refused[0].what).toBe('Could not be opened: Out of memory.');
    expect(report({ refused: [refusalOf('x.mp4', 'what')] })!.refused[0].what).toBe('Could not be opened.');
  });
});

describe('importReports', () => {
  // Each begins in a project of its own.
  let project = '';
  beforeEach(() => importReports.open((project = `p${Math.random()}`)));

  it('keeps each message until it is closed', () => {
    let told = 0;
    const off = importReports.subscribe(() => told++);
    importReports.tell({ total: 1, refused: [refused('a.jpg', 'damaged')], flawed: [] });
    importReports.tell({ total: 1, refused: [], flawed: [flawed({})] });
    importReports.tell({ total: 1, refused: [refused('b.jpg', 'empty')], flawed: [] });
    expect(told).toBe(2);
    const [a, b] = importReports.get();
    expect(a.id).not.toBe(b.id);
    importReports.close(a.id);
    expect(importReports.get()).toEqual([b]);
    // The project is opened anew, and then another: what was said of the files of this one is over.
    importReports.open(project);
    expect(importReports.get()).toEqual([b]);
    importReports.open('another');
    expect(importReports.get()).toEqual([]);
    expect(told).toBe(4);
    importReports.open('a third');
    expect(told).toBe(4);
    off();
  });

  it('takes one that came after its project was left into the next, until it is closed', () => {
    importReports.tell({ total: 1, refused: [refused('c.jpg', 'empty')], flawed: [], left: 'Trip' });
    importReports.tell({ total: 1, refused: [refused('d.jpg', 'empty')], flawed: [] });
    const [late] = importReports.get();
    importReports.open('another');
    expect(importReports.get()).toEqual([late]);
    importReports.close(late.id);
    expect(importReports.get()).toEqual([]);
  });

  it('keeps them for a project that goes on under another id', () => {
    importReports.tell({ total: 1, refused: [refused('a.jpg', 'damaged')], flawed: [] });
    const said = importReports.get();
    // Some other project moves, and then this one.
    importReports.move('elsewhere', 'new');
    importReports.move(project, 'moved');
    importReports.open('moved');
    expect(importReports.get()).toBe(said);
    importReports.open(project);
    expect(importReports.get()).toEqual([]);
  });
});
