/**
 * Which layout of the document a value takes to be read rightly: too low a number, and somebody with
 * an older build loses the value or sees something else; too high a one, and they are out of a
 * project they could work in.
 */
import { describe, expect, it } from 'vitest';
import {
  ASSET_DEFAULTS,
  BASE_SCHEMA,
  DEFAULT_COMPRESSOR,
  DEFAULT_DUCK,
  DEFAULT_EQ,
  DEFAULT_GRADE,
  DEFAULT_MASK,
  DEFAULT_STEADY,
  DEFAULT_SETTINGS,
  DEFAULT_SHAPE,
  DEFAULT_TEXT,
  FILE_SCHEMA,
  MAIN,
  SCHEMA_VERSION,
  SETTINGS_SCHEMA,
  fileSchema,
  layoutOf,
  layoutOfProject,
  makeClip,
  makeEffect,
  makeTrack,
  makeTransition,
  parseProjectFile,
  serializeProject,
  whyNotRead,
} from '../src';
import type { Asset, Clip, ClipType, Edit, LayoutMap, Project } from '../src';
import { randomProject, seeded } from './compound-random';
import { compound, scene } from './store-sequences-helpers';

/** The layout `value` takes in an entry that has the fields `entry` besides. */
const asks = (map: LayoutMap, key: string, value: unknown, entry: object = {}): number =>
  layoutOf(map, key, value, {
    field: (name) => (entry as Record<string, unknown>)[name],
    inside: (id) => id === 'inner',
  });

/** The highest layout any field of `entry` takes. */
const asksWhole = (map: LayoutMap, entry: object): number =>
  Math.max(...Object.entries(entry).map(([key, value]) => asks(map, key, value, entry)));

const LOOK = { id: 'look', type: 'look', enabled: true, params: { look: 'goldenHour', amount: 1 } };

describe('the layout a value takes', () => {
  it('is the first for everything a project could hold from the start', () => {
    const types: ClipType[] = ['video', 'audio', 'image', 'text', 'shape'];
    for (const type of types) {
      expect(asksWhole('clips', makeClip(type, 'outer')), type).toBe(BASE_SCHEMA);
    }
    const full: Clip = makeClip('video', 'outer', {
      assetId: 'file',
      grade: { ...DEFAULT_GRADE, exposure: 1 },
      mask: DEFAULT_MASK,
      text: DEFAULT_TEXT,
      shape: DEFAULT_SHAPE,
      effects: [makeEffect('gaussianBlur')!],
      keyframes: { opacity: [{ t: 0, v: 1, e: 'linear' }] },
      transIn: makeTransition('dissolve', 6),
      transOut: makeTransition('dissolve', 6),
    });
    expect(asksWhole('clips', full)).toBe(BASE_SCHEMA);
    for (const fit of ['contain', 'cover', 'stretch', 'none']) {
      expect(asks('clips', 'fit', fit)).toBe(BASE_SCHEMA);
    }
    for (const kind of ['video', 'audio'] as const) {
      const track = { ...makeTrack(kind, 0), eq: DEFAULT_EQ, compressor: DEFAULT_COMPRESSOR };
      expect(asksWhole('tracks', track)).toBe(BASE_SCHEMA);
    }
    expect(asksWhole('settings', DEFAULT_SETTINGS)).toBe(BASE_SCHEMA);
  });

  it('is 3 for a setting with a key of its own, and for anything of a compound clip', () => {
    for (const [map, key, value] of [
      ['clips', 'grade.exposure', 0.5],
      ['clips', 'text.stroke.width', 2],
      ['clips', 'kf.opacity', null],
      ['clips', 'fx.a', makeEffect('gaussianBlur')],
      ['clips', 'fx.a', null],
      ['clips', 'fx.a.params.radius', 5],
      ['tracks', 'eq.low', 3],
      ['clips', 'seqId', 'X'],
      ['clips', 'trackId', 'inner'],
      ['sequences', 'name', 'Opening'],
      ['seqTracks', 'name', 'V1'],
      ['seqTracks', 'eq.low', 3],
    ] as const) {
      expect(asks(map, key, value), `${map} ${key}`).toBe(SETTINGS_SCHEMA);
    }
    expect(SETTINGS_SCHEMA).toBe(3);
    expect(asks('clips', 'seqId', null)).toBe(BASE_SCHEMA);
    expect(asks('clips', 'trackId', 'outer')).toBe(BASE_SCHEMA);
  });

  it('is 4 for a clip on a blurred copy of itself', () => {
    expect(asks('clips', 'fit', 'blur')).toBe(4);
    expect(SCHEMA_VERSION).toBe(5);
  });

  it('is 4 for a look, whether it is written with the list it is in or on its own, and not for what else is in there', () => {
    const blur = makeEffect('gaussianBlur')!;
    expect(asks('clips', 'effects', [blur, LOOK])).toBe(4);
    expect(asks('clips', 'fx.look', LOOK)).toBe(4);
    // Taking it off takes no more than any setting does, nor does another effect beside it.
    expect(asks('clips', 'fx.look', null)).toBe(3);
    expect(asks('clips', `fx.${blur.id}.enabled`, false, { effects: [LOOK] })).toBe(3);
    expect(asks('clips', 'effects', [blur])).toBe(1);
  });

  it('is 4 for a title that grows upwards and for one that was fitted, whole or under a key of its own', () => {
    const fitted = [1920, 1080, 0.09, 0, 0, 0.05, 0, 0];
    expect(asks('clips', 'text', { ...DEFAULT_TEXT, grow: 'up' })).toBe(4);
    expect(asks('clips', 'text', { ...DEFAULT_TEXT, fitted })).toBe(4);
    expect(asks('clips', 'text.grow', 'up')).toBe(4);
    expect(asks('clips', 'text.fitted', fitted)).toBe(4);
    // As every title was before, and the words of one that does grow upwards.
    expect(asks('clips', 'text', DEFAULT_TEXT)).toBe(1);
    expect(asks('clips', 'text.grow', 'middle')).toBe(3);
    expect(asks('clips', 'text.fitted', null)).toBe(3);
    expect(asks('clips', 'text.content', 'Hello', { text: { ...DEFAULT_TEXT, grow: 'up' } })).toBe(3);
  });

  it('is 5 for a title whose words are shown as they are spoken, and for one that has times for them', () => {
    const spoken = { style: 'box', color: '#ff0000' };
    expect(asks('clips', 'text', { ...DEFAULT_TEXT, spoken })).toBe(5);
    expect(asks('clips', 'text', { ...DEFAULT_TEXT, grow: 'up', words: [[0, 'Hello']] })).toBe(5);
    expect(asks('clips', 'text.spoken.style', 'one')).toBe(5);
    expect(asks('clips', 'text.words', [[0, 'Hello']])).toBe(5);
    expect(asks('clips', 'text.spoken.style', 'together')).toBe(3);
    expect(asks('clips', 'text.spoken.color', '#ff0000')).toBe(3);
    expect(asks('clips', 'text.words', null)).toBe(3);
  });

  it('is 4 for a transition on a sound, and not for one on a picture or for none', () => {
    const fade = makeTransition('dissolve', 6);
    for (const key of ['transIn', 'transOut']) {
      expect(asks('clips', key, fade, { type: 'audio' })).toBe(4);
      expect(asks('clips', key, null, { type: 'audio' })).toBe(1);
      expect(asks('clips', key, fade, { type: 'video' })).toBe(1);
      expect(asks('clips', key, fade)).toBe(1);
    }
  });

  it('is 4 for the sound of the whole project where it is not what older builds play', () => {
    for (const [key, value] of [
      ['masterVolume', 3],
      ['masterVolume', -0.1],
      ['limiter', false],
      ['ceiling', -2],
    ] as const) {
      expect(asks('settings', key, value), `${key} ${value}`).toBe(4);
      expect(asks('settings', key, DEFAULT_SETTINGS[key])).toBe(BASE_SCHEMA);
    }
    // Which number the loudness is held against changes nothing that is heard.
    expect(asks('settings', 'loudnessTarget', 'podcast')).toBe(BASE_SCHEMA);
  });

  it('is 4 for a track that goes down while somebody speaks, and for one with points', () => {
    const on = { ...DEFAULT_DUCK, enabled: true };
    for (const map of ['tracks', 'seqTracks'] as const) {
      const least = map === 'tracks' ? BASE_SCHEMA : SETTINGS_SCHEMA;
      expect(asks(map, 'duck', on)).toBe(4);
      expect(asks(map, 'duck.enabled', true)).toBe(4);
      expect(asks(map, 'volumeKeys', [{ t: 0, v: -6, e: 'linear' }])).toBe(4);
      // What is switched off, or set beside the switch, is heard by nobody.
      expect(asks(map, 'duck', DEFAULT_DUCK)).toBe(least);
      expect(asks(map, 'duck', null)).toBe(least);
      expect(asks(map, 'duck.amount', -20)).toBe(SETTINGS_SCHEMA);
      expect(asks(map, 'duck.enabled', false)).toBe(SETTINGS_SCHEMA);
      expect(asks(map, 'volumeKeys', null)).toBe(least);
      expect(asks(map, 'volumeKeys', [])).toBe(least);
      // That somebody speaks on a track changes nothing until another one goes by it.
      expect(asks(map, 'speech', true)).toBe(least);
    }
  });

  it('is 5 for a mask that moves, and not for keyframes of anything else', () => {
    expect(SCHEMA_VERSION).toBe(5);
    const kfs = [{ t: 0, v: 0.2, e: 'linear' }];
    for (const key of ['x', 'y', 'w', 'h', 'rotation']) {
      expect(asks('clips', 'keyframes', { opacity: kfs, [`mask:${key}`]: kfs }), key).toBe(5);
      expect(asks('clips', `kf.mask:${key}`, kfs), key).toBe(5);
      // Keyframes that were taken away again.
      expect(asks('clips', 'keyframes', { [`mask:${key}`]: [] }), key).toBe(1);
      expect(asks('clips', `kf.mask:${key}`, null), key).toBe(3);
    }
    expect(asks('clips', 'keyframes', { opacity: kfs, 'fx:a:x': kfs, 'mask:feather': kfs })).toBe(1);
    expect(asks('clips', 'kf.fx:a:x', kfs)).toBe(3);
    // A mask that stays where it is was there from the start.
    expect(asks('clips', 'mask', DEFAULT_MASK)).toBe(1);
  });

  it('is 5 for an area that is hidden, whatever else the clip has', () => {
    const hidden = makeEffect('hideArea')!;
    const blur = makeEffect('gaussianBlur')!;
    for (const effects of [[hidden], [blur, hidden], [LOOK, hidden], [hidden, LOOK]])
      expect(asks('clips', 'effects', effects)).toBe(5);
    expect(asks('clips', `fx.${hidden.id}`, hidden)).toBe(5);
    expect(asks('clips', `fx.${hidden.id}`, null)).toBe(3);
  });

  it('is 5 for a clip whose shaking is taken out, and not while that is switched off', () => {
    const steady = { ...DEFAULT_STEADY, path: 'AgAA' };
    expect(asks('clips', 'steady', steady)).toBe(5);
    expect(asks('clips', 'steady', { ...steady, enabled: false })).toBe(1);
    expect(asks('clips', 'steady', null)).toBe(1);
    expect(asks('clips', 'steady.enabled', true)).toBe(5);
    expect(asks('clips', 'steady.enabled', false)).toBe(3);
    expect(asks('clips', 'steady.strength', 0.5)).toBe(5);
  });

  it('is the first for what a file says of itself: until when it has a picture and a sound, and its age', () => {
    // A build that does not read it shows the last frame and plays silence there all the same.
    const ends = { videoEnds: 20, audioEnds: 21.5, recordedAt: 1, partUnread: true };
    const file: Asset = { ...ASSET_DEFAULTS, id: 'short', name: 'short.mp4', kind: 'video', ...ends };
    expect(asksWhole('assets', file)).toBe(BASE_SCHEMA);
    const p = after({ op: 'addAsset', asset: file });
    expect(p.assets.short).toMatchObject(ends);
    expect([layoutOfProject(p), fileSchema(p)]).toEqual([1, 1]);
  });

  it('is found for anything that can stand in a document', () => {
    const odd: unknown[] = [
      undefined,
      null,
      0,
      NaN,
      '',
      'blur',
      true,
      [],
      [null],
      [LOOK, 7],
      {},
      { type: 'look' },
    ];
    odd.push({ type: 'hideArea' }, [{ type: 'hideArea' }], { 'mask:x': [0] }, { 'mask:x': 1 });
    const keys = [
      'fit',
      'effects',
      'text',
      'text.grow',
      'text.fitted',
      'fx.look',
      'fx.',
      'fx.a.params.',
      'keyframes',
      'kf.',
      'kf.mask:x',
      'transIn',
      'seqId',
      'trackId',
      'eq',
    ];
    keys.push('clearVoice', 'masterVolume', 'limiter', 'ceiling', 'duck', 'duck.enabled', 'volumeKeys');
    keys.push('__proto__', 'constructor', 'toString', 'constructor.name', '__proto__.x', '.', '', 'nobody.x');
    for (const map of ['settings', 'assets', 'tracks', 'clips', 'sequences', 'seqTracks'] as const) {
      for (const key of keys) {
        for (const value of odd) {
          expect([1, 3, 4, 5], `${map} ${key} ${JSON.stringify(value)}`).toContain(asks(map, key, value));
        }
      }
    }
  });
});

/** The project of the scene after `edits`, showing its main timeline. */
function after(...edits: Edit[]): Project {
  const { s } = scene();
  s.commit(edits);
  return s.root();
}

const blurred: Edit = { op: 'updateClip', id: 'v1a', patch: { fit: 'blur' } };

describe('the layout a project takes', () => {
  it('is that of what is in it, on every timeline, whichever is shown', () => {
    const plain = after();
    expect([layoutOfProject(plain), fileSchema(plain)]).toEqual([1, 1]);
    const { s } = scene();
    s.commit(compound(s.get(), ['v1a', 'v1b'], 'X'));
    // A file with compound clips has the number it always had.
    expect([layoutOfProject(s.root()), fileSchema(s.root())]).toEqual([3, 2]);
    s.commit([blurred]);
    expect(s.root().clips.v1a).toBeUndefined();
    expect([layoutOfProject(s.root()), fileSchema(s.root())]).toEqual([4, 4]);
    s.look('X');
    expect([layoutOfProject(s.get()), fileSchema(s.get())]).toEqual([4, 4]);
    // A clip that shows a compound clip that is gone, with none left.
    const { s: other, v2 } = scene();
    const shows = makeClip('video', v2.id, { id: 'shows', start: 300, duration: 9, seqId: 'gone' });
    other.commit([{ op: 'addClip', clip: shows }]);
    expect(Object.keys(other.root().sequences)).toEqual([MAIN]);
    expect([layoutOfProject(other.root()), fileSchema(other.root())]).toEqual([3, 2]);
  });

  it('is told by a file: what an older build would lose or show wrongly is turned away by it', () => {
    /** What a build that reads files up to `reads` makes of a text (`parseProjectFile` of each of them). */
    const opens = (text: string, reads: number): boolean => {
      const { format, schema } = JSON.parse(text);
      return format === 'tandem-project' || (format === 'tandem-project-2' && reads > 1 && schema <= reads);
    };
    const plain = serializeProject(after());
    const { s } = scene();
    s.commit(compound(s.get(), ['v1a', 'v1b'], 'X'));
    const inside = serializeProject(s.root());
    const blur = after(blurred);
    const text = serializeProject(blur);
    expect([1, 2, 4].map((reads) => opens(plain, reads))).toEqual([true, true, true]);
    expect([1, 2, 4].map((reads) => opens(inside, reads))).toEqual([false, true, true]);
    expect([1, 2, 4].map((reads) => opens(text, reads))).toEqual([false, false, true]);
    expect(text).toMatch(/^\{"format":"tandem-project-2","schema":4,"project":\{/);
    expect(parseProjectFile(text)).toEqual(blur);
    expect(parseProjectFile(text)!.clips.v1a.fit).toBe('blur');
    // The one that reads 4 turns away a voice that is made clear, which it would play with all of its noise.
    const clear = serializeProject(
      after(blurred, { op: 'updateClip', id: 'v1a', patch: { clearVoice: 60 } }),
    );
    expect([1, 2, 4, 5].map((reads) => opens(clear, reads))).toEqual([false, false, false, true]);
    // A build that shows all of that and lets no mask move is out there as well.
    const line = [
      { t: 0, v: 0.2, e: 'linear' as const },
      { t: 9, v: 0.8, e: 'linear' as const },
    ];
    const patch = { mask: { ...DEFAULT_MASK }, keyframes: { 'mask:x': line } };
    const moving = after({ op: 'updateClip', id: 'v1a', patch });
    const moves = serializeProject(moving);
    expect([1, 2, 4, 5].map((reads) => opens(moves, reads))).toEqual([false, false, false, true]);
    expect(parseProjectFile(moves)).toEqual(moving);
    expect(
      opens(serializeProject(after({ op: 'updateClip', id: 'v1a', patch: { mask: patch.mask } })), 1),
    ).toBe(true);
    // And this build does the same with what comes after it.
    const later = text.replace('"schema":4', `"schema":${FILE_SCHEMA + 1}`);
    expect(parseProjectFile(later)).toBeNull();
    expect(whyNotRead(later)).toContain('newer version of Tandem');
  });

  it('is the first for projects made up of everything there was before', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const p = randomProject(seeded(seed * 7919));
      expect(layoutOfProject(p), `project ${seed}`).toBe(1);
      expect(serializeProject(p).startsWith('{"format":"tandem-project","schema":1,')).toBe(true);
    }
  });
});
