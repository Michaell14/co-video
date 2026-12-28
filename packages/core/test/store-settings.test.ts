import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  CLIP_DEFAULTS,
  DEFAULT_COMPRESSOR,
  DEFAULT_DUCK,
  DEFAULT_EQ,
  DEFAULT_GRADE,
  DEFAULT_MASK,
  DEFAULT_SHAPE,
  DEFAULT_STEADY,
  DEFAULT_TEXT,
  FLAT_CURVE,
  IDENTITY_CURVE,
  ProjectStore,
  SETTINGS_SCHEMA,
  TRACK_DEFAULTS,
  changeFrameRate,
  makeCompound,
  parseProjectFile,
  pasteClips,
  removeEffect,
  serializeProject,
  setEffectParam,
  splitClips,
  trimClips,
  tracksOf,
} from '../src';
import type { Clip, EffectInstance, Grade, ID, Keyframe, Mask, TextProps, Track, Transition } from '../src';
import { settingsOf } from '../src/settings';
import { done } from './compound-store-helpers';
import { CLIP, change, clipOf, ownKeys, withClip } from './settings-helpers';
import { fork, mapOf, open, sync, written } from './store-sequences-helpers';

const grade = (g: Partial<Grade> = {}): Grade => ({ ...DEFAULT_GRADE, ...g });
const mask = (m: Partial<Mask> = {}): Mask => ({ ...DEFAULT_MASK, ...m });
const text = (t: Partial<TextProps> = {}): TextProps => ({ ...DEFAULT_TEXT, ...t });
const blur = (radius = 5, id = 'E'): EffectInstance => ({
  id,
  type: 'gaussianBlur',
  enabled: true,
  params: { radius },
});
const line = (from: number, to = 1, end = 10): Keyframe[] => [
  { t: 0, v: from, e: 'linear' },
  { t: end, v: to, e: 'linear' },
];

/** What the document holds of the clip, as it is. */
const flat = (s: ProjectStore, id = CLIP): Record<string, unknown> => mapOf(s, 'clips').get(id)!.toJSON();
const schemaOf = (s: ProjectStore): unknown => s.doc.getMap('meta').get('schema');

/**
 * Runs `work` for two people on one project, twice: of two things written at the same moment the one
 * of the greater client id wins, and either of the two has to be that person once.
 */
function two(init: Partial<Clip>, work: (a: ProjectStore, b: ProjectStore) => void): void {
  for (const [one, other] of [
    [20, 30],
    [30, 20],
  ]) {
    const root = withClip(init);
    work(fork(root, one), fork(root, other));
  }
}

describe('two people at one clip', () => {
  it('keeps what each of them did apart from the other: the words of a title and its colour, two sliders, two effects', () => {
    // As in the finding: one offline corrects the title, sets Contrast and adds a blur, while the
    // other colours the same title, sets Exposure and adds a glow.
    two({ text: text({ content: 'Teh title' }), grade: grade(), effects: [] }, (a, b) => {
      change(a, { text: { ...clipOf(a).text!, content: 'The title' } });
      change(a, { grade: { ...clipOf(a).grade!, contrast: 0.4 } });
      change(a, { effects: [blur()] });
      change(b, { text: { ...clipOf(b).text!, color: '#ffff00' } });
      change(b, { grade: { ...clipOf(b).grade!, exposure: 1.2 } });
      change(b, { effects: [{ ...blur(3, 'G'), type: 'glow' }] });
      sync(a, b);
      expect(clipOf(a)).toEqual(clipOf(b));
      expect(clipOf(a).text).toEqual(text({ content: 'The title', color: '#ffff00' }));
      expect(clipOf(a).grade).toEqual(grade({ contrast: 0.4, exposure: 1.2 }));
      expect(
        clipOf(a)
          .effects.map((e) => e.id)
          .sort(),
      ).toEqual(['E', 'G']);
      // And each takes back their own.
      while (a.canUndo) expect(a.undo().changed).toBe(true);
      sync(a, b);
      expect(clipOf(b).text).toEqual(text({ content: 'Teh title', color: '#ffff00' }));
      expect(clipOf(b).grade).toEqual(grade({ exposure: 1.2 }));
      expect(clipOf(b).effects.map((e) => e.id)).toEqual(['G']);
    });
  });

  it('loses neither of two gestures that go on at once, with news on its way for several steps', () => {
    two({ text: text({ content: '' }) }, (a, b) => {
      const words = 'The quick brown fox jumps over the lazy dog';
      const late: [ProjectStore, Uint8Array][] = [];
      for (let i = 1; i <= words.length; i++) {
        late.push([
          b,
          written(a, () => change(a, { text: { ...clipOf(a).text!, content: words.slice(0, i) } })),
        ]);
        late.push([a, written(b, () => change(b, { text: { ...clipOf(b).text!, size: i / 100 } }))]);
        // Whatever was sent three steps ago arrives now.
        for (const [to, news] of late.splice(0, late.length - 6)) Y.applyUpdate(to.doc, news, 'remote');
        // What a person is typing or dragging stands still under nobody's hands.
        expect(clipOf(a).text!.content).toBe(words.slice(0, i));
        expect(clipOf(b).text!.size).toBe(i / 100);
      }
      sync(a, b);
      expect(clipOf(a).text).toEqual(text({ content: words, size: words.length / 100 }));
      expect(clipOf(b)).toEqual(clipOf(a));
    });
  });

  it('gives the same setting to one of them, and all of them the same', () => {
    two({ grade: grade() }, (a, b) => {
      change(a, { grade: grade({ exposure: 0.1, contrast: 0.1 }) });
      change(b, { grade: grade({ exposure: 0.2, tint: 0.2 }) });
      sync(a, b);
      expect(clipOf(a).grade).toEqual(clipOf(b).grade);
      expect(clipOf(a).grade).toEqual(
        grade({ exposure: a.doc.clientID > b.doc.clientID ? 0.1 : 0.2, contrast: 0.1, tint: 0.2 }),
      );
    });
  });

  it('lets both begin the first grade of a clip', () => {
    two({}, (a, b) => {
      change(a, { grade: grade({ exposure: 0.4 }) });
      change(b, { grade: grade({ contrast: 0.3 }) });
      sync(a, b);
      expect(clipOf(a).grade).toEqual(grade({ exposure: 0.4, contrast: 0.3 }));
      a.undo();
      sync(a, b);
      expect(clipOf(b).grade).toEqual(grade({ contrast: 0.3 }));
      b.undo();
      sync(a, b);
      expect(clipOf(a).grade).toBeNull();
      expect(ownKeys(a)).toEqual([]);
    });
  });

  it('keeps a setting that one changes while the other resets the grade', () => {
    two({ grade: grade({ exposure: 0.5, contrast: 0.2 }) }, (a, b) => {
      change(b, { grade: { ...clipOf(b).grade!, tint: 0.3 } });
      sync(a, b);
      change(a, { grade: null });
      expect(clipOf(a).grade).toBeNull();
      change(b, { grade: { ...clipOf(b).grade!, saturation: 1.4 } });
      sync(a, b);
      expect(clipOf(a).grade).toEqual(grade({ saturation: 1.4 }));
      a.undo();
      sync(a, b);
      expect(clipOf(b).grade).toEqual(grade({ exposure: 0.5, contrast: 0.2, tint: 0.3, saturation: 1.4 }));
      a.redo();
      sync(a, b);
      expect(clipOf(b).grade).toEqual(grade({ saturation: 1.4 }));
      b.undo();
      sync(a, b);
      expect(clipOf(a).grade).toBeNull();
    });
  });

  it('leaves a reset standing when somebody takes back an earlier one of their own', () => {
    two({ grade: grade({ exposure: 0.5 }) }, (a, b) => {
      change(a, { grade: null });
      change(a, { grade: grade({ contrast: 0.2 }) });
      sync(a, b);
      change(b, { grade: null });
      sync(a, b);
      expect(a.undo()).toEqual({ changed: false, dropped: 2 });
      sync(a, b);
      expect(clipOf(b).grade).toBeNull();
      b.undo();
      sync(a, b);
      expect(clipOf(a).grade).toEqual(grade({ contrast: 0.2 }));
    });
  });

  it('keeps keyframes of one property that one sets while the other animates another one, or takes one away', () => {
    two({ keyframes: { x: line(0.5) } }, (a, b) => {
      change(a, { keyframes: { ...clipOf(a).keyframes, opacity: line(0) } });
      change(b, { keyframes: { ...clipOf(b).keyframes, rotation: line(90) } });
      sync(a, b);
      expect(clipOf(a).keyframes).toEqual({ x: line(0.5), opacity: line(0), rotation: line(90) });
      expect(clipOf(b)).toEqual(clipOf(a));
      change(a, { keyframes: { opacity: line(0), rotation: line(90) } });
      change(b, { keyframes: { ...clipOf(b).keyframes, y: line(2) } });
      sync(a, b);
      expect(Object.keys(clipOf(b).keyframes).sort()).toEqual(['opacity', 'rotation', 'y']);
      a.undo();
      sync(a, b);
      expect(clipOf(b).keyframes.x).toEqual(line(0.5));
    });
  });

  it('gives everybody the same project file, whoever has set what first', () => {
    two({ effects: [blur()] }, (a, b) => {
      change(a, { keyframes: { y: line(0) }, effects: [{ ...blur(), params: { radius: 5, two: 2 } }] });
      change(b, { keyframes: { x: line(1) }, effects: [{ ...blur(), params: { radius: 5, one: 1 } }] });
      sync(a, b);
      expect(Object.keys(clipOf(a).keyframes).sort()).toEqual(['x', 'y']);
      expect(serializeProject(b.get())).toBe(serializeProject(a.get()));
    });
  });

  it('keeps settings of a track apart as well', () => {
    const root = withClip();
    const [a, b] = [fork(root, 20), fork(root, 30)];
    const id = tracksOf(root.get()).audio[0].id;
    const trackOf = (s: ProjectStore) => s.get().tracks[id];
    a.commit([{ op: 'updateTrack', id, patch: { eq: { ...DEFAULT_EQ, enabled: true, low: 3 } } }]);
    b.commit([{ op: 'updateTrack', id, patch: { eq: { ...DEFAULT_EQ, high: -2 } } }]);
    a.commit([{ op: 'updateTrack', id, patch: { compressor: { ...DEFAULT_COMPRESSOR, enabled: true } } }]);
    b.commit([{ op: 'updateTrack', id, patch: { compressor: { ...DEFAULT_COMPRESSOR, ratio: 6 } } }]);
    sync(a, b);
    expect(trackOf(a)).toEqual(trackOf(b));
    expect(trackOf(a).eq).toEqual({ ...DEFAULT_EQ, enabled: true, low: 3, high: -2 });
    expect(trackOf(a).compressor).toEqual({ ...DEFAULT_COMPRESSOR, enabled: true, ratio: 6 });
    a.undo();
    a.undo();
    sync(a, b);
    expect(trackOf(b).compressor).toEqual({ ...DEFAULT_COMPRESSOR, ratio: 6 });
    expect(trackOf(b).eq).toEqual({ ...DEFAULT_EQ, high: -2 });
  });

  it('does not bring back a clip that somebody else has deleted when a setting is taken back', () => {
    two({}, (a, b) => {
      change(a, { grade: grade({ exposure: 0.4 }) });
      sync(a, b);
      b.commit([{ op: 'removeClip', id: CLIP }]);
      sync(a, b);
      a.undo();
      sync(a, b);
      expect(clipOf(a)).toBeUndefined();
      b.undo();
      sync(a, b);
      expect(clipOf(a).grade).toEqual(grade({ exposure: 0.4 }));
      expect(clipOf(b)).toEqual(clipOf(a));
    });
  });
});

describe('what went with a grade, an effect or keyframes that somebody has removed', () => {
  const own = { exposure: 0.4, contrast: 0.3 };
  /** Sets `patch`, takes that back, and does the same with something else: of the first no step knows any more. */
  const tried = (s: ProjectStore, patch: Partial<Clip>): void => {
    for (const p of [patch, { name: 'Another' }]) {
      change(s, p);
      s.undo();
    }
  };
  /** Each with a setting under a key of its own, how it is removed, and another try at the same setting. */
  const removals: [init: Partial<Clip>, set: Partial<Clip>, gone: Partial<Clip>, again: Partial<Clip>][] = [
    [{}, { grade: grade(own) }, { grade: null }, { grade: grade({ exposure: 0.9 }) }],
    [{ effects: [blur()] }, { effects: [blur(9)] }, { effects: [] }, { effects: [blur(2)] }],
    [{}, { effects: [blur(9)] }, { effects: [] }, { effects: [blur(2)] }],
    [{}, { keyframes: { x: line(0.2) } }, { keyframes: {} }, { keyframes: { x: line(0.7) } }],
    [
      { keyframes: { x: line(0) } },
      { keyframes: { x: line(2) } },
      { keyframes: {} },
      { keyframes: { x: [] } },
    ],
  ];

  it('comes back when that is taken back, whatever was tried in between', () => {
    for (const [init, set, gone, again] of removals) {
      const s = withClip(init);
      change(s, set);
      const had = clipOf(s);
      change(s, gone);
      const without = clipOf(s);
      tried(s, again);
      expect(clipOf(s)).toEqual(without);
      expect(s.undo()).toEqual({ changed: true, dropped: 0 });
      expect(clipOf(s)).toEqual(had);
      s.redo();
      expect(clipOf(s)).toEqual(without);
      s.undo();
      s.undo();
      expect(clipOf(s)).toMatchObject(init);
      expect(s.canUndo).toBe(false);
    }
  });

  it('comes back also when the clip was deleted and is there again', () => {
    for (const [init, set, gone] of removals) {
      const s = withClip(init);
      change(s, set);
      const had = clipOf(s);
      change(s, gone);
      const without = clipOf(s);
      s.commit([{ op: 'removeClip', id: CLIP }]);
      s.undo();
      s.undo();
      expect(clipOf(s)).toEqual(had);
      s.redo();
      expect(clipOf(s)).toEqual(without);
    }
  });

  it('comes back also when the clip was deleted twice, and something tried before and in between', () => {
    for (const [init, set, gone, again] of removals) {
      const s = withClip(init);
      const back = (): void => {
        s.commit([{ op: 'removeClip', id: CLIP }]);
        s.undo();
      };
      change(s, set);
      const had = clipOf(s);
      change(s, gone);
      change(s, again);
      back();
      s.undo();
      tried(s, { name: 'Other' });
      tried(s, again);
      back();
      s.undo();
      expect(clipOf(s)).toEqual(had);
    }
  });

  it('comes back also when somebody else has tried something and taken it back', () => {
    two({}, (a, b) => {
      change(a, { grade: grade(own) });
      change(a, { grade: null });
      sync(a, b);
      tried(b, { grade: grade({ exposure: 0.9 }) });
      sync(a, b);
      a.undo();
      sync(a, b);
      expect(clipOf(b).grade).toEqual(grade(own));
    });
  });

  it('leaves alone what somebody else has set since, also in a clip that has come back', () => {
    for (const back of [false, true]) {
      two({}, (a, b) => {
        change(a, { grade: grade(own) });
        change(a, { grade: null });
        if (back) {
          a.commit([{ op: 'removeClip', id: CLIP }]);
          a.undo();
        }
        sync(a, b);
        change(b, { grade: grade({ exposure: 0.9 }) });
        sync(a, b);
        a.undo();
        sync(a, b);
        expect(clipOf(b).grade).toEqual(grade({ ...own, exposure: 0.9 }));
        expect(clipOf(a)).toEqual(clipOf(b));
      });
    }
  });

  it('stays away when somebody else has set keyframes there since and removed them again', () => {
    two({}, (a, b) => {
      change(a, { keyframes: { x: line(0.2) } });
      change(a, { keyframes: {} });
      sync(a, b);
      change(b, { keyframes: { x: line(0.7) } });
      change(b, { keyframes: {} });
      sync(a, b);
      a.undo();
      sync(a, b);
      expect(clipOf(b).keyframes).toEqual({});
    });
  });

  it('comes back as somebody else had it when they set it while it was being removed', () => {
    two({}, (a, b) => {
      change(a, { grade: grade(own) });
      sync(a, b);
      // One gesture of the first removes the grade twice, and the other has set something in between.
      a.commit([{ op: 'updateClip', id: CLIP, patch: { grade: null } }]);
      sync(a, b);
      change(b, { grade: grade({ exposure: 0.9 }) });
      sync(a, b);
      a.commit([{ op: 'updateClip', id: CLIP, patch: { grade: null } }], { merge: true });
      expect(clipOf(a).grade).toBeNull();
      a.undo();
      sync(a, b);
      expect(clipOf(b).grade?.exposure).toBe(0.9);
    });
  });
});

describe('a mask that two people have made anew alike', () => {
  it('leaves the one from before with all its settings, for the one who takes both back', () => {
    two({ mask: mask() }, (a, b) => {
      change(a, { mask: mask({ x: 0.1 }) });
      change(a, { mask: null });
      sync(a, b);
      change(a, { mask: mask({ w: 0.3 }) });
      change(b, { mask: mask({ w: 0.3 }) });
      sync(a, b);
      a.undo();
      a.undo();
      sync(a, b);
      expect(clipOf(b).mask).toEqual(mask({ x: 0.1 }));
    });
  });
});

describe('an effect that two people have to do with', () => {
  it('comes back with what the other has set on it since', () => {
    two({}, (a, b) => {
      change(a, { effects: [blur(5)] });
      sync(a, b);
      change(b, setEffectParam(clipOf(b), 'E', 'radius', 40));
      sync(a, b);
      a.undo();
      sync(a, b);
      expect(clipOf(b).effects).toEqual([]);
      a.redo();
      sync(a, b);
      expect(clipOf(b).effects).toEqual([blur(40)]);
      b.undo();
      sync(a, b);
      expect(clipOf(a).effects).toEqual([blur(5)]);
    });
  });

  it('stays away when one removes it while the other adjusts it, and has the setting once it is back', () => {
    for (const own of [false, true]) {
      two(own ? {} : { effects: [blur(5)] }, (a, b) => {
        if (own) {
          a.commit([{ op: 'updateClip', id: CLIP, patch: { effects: [blur(5)] } }], { undoable: false });
          sync(a, b);
        }
        change(a, removeEffect(clipOf(a), 'E'));
        change(b, setEffectParam(clipOf(b), 'E', 'radius', 40));
        sync(a, b);
        expect(clipOf(a).effects).toEqual([]);
        expect(clipOf(b)).toEqual(clipOf(a));
        a.undo();
        sync(a, b);
        expect(clipOf(b).effects).toEqual([blur(40)]);
      });
    }
  });

  it('keeps the settings of the one somebody else has made of it since', () => {
    two({ effects: [blur(5)] }, (a, b) => {
      change(a, setEffectParam(clipOf(a), 'E', 'radius', 40));
      const other = (softness: number): EffectInstance => ({
        id: 'E',
        type: 'glow',
        enabled: true,
        params: { radius: 9, softness },
      });
      change(a, { effects: [other(1)] });
      sync(a, b);
      change(b, { effects: [{ ...blur(12), params: { radius: 12, strength: 1 } }] });
      const made = clipOf(b).effects;
      sync(a, b);
      expect(a.undo().changed).toBe(false);
      sync(a, b);
      expect(clipOf(b).effects).toEqual(made);
    });
  });
});

describe('the order of effects', () => {
  const list = (ids: string): EffectInstance[] => Array.from(ids, (id) => blur(5, id));
  const order = (s: ProjectStore): string =>
    clipOf(s)
      .effects.map((e) => e.id)
      .join('');
  const arrange = (s: ProjectStore, ids: string): void => {
    const there = new Map(clipOf(s).effects.map((e) => [e.id, e]));
    change(s, { effects: Array.from(ids, (id) => there.get(id) ?? blur(5, id)) });
    expect(order(s)).toBe(ids);
  };

  it('is what comes of the work of both', () => {
    const cases: [from: string, one: string[], other: string[], both: string | null][] = [
      ['ABCD', ['BACD'], ['ABDC'], 'BADC'],
      ['ABC', ['ABCX'], ['CAB'], 'CABX'],
      ['AB', ['ABX'], ['ABY'], 'ABXY'],
      ['AB', ['AXB'], ['AYB'], 'AXYB'],
      ['ABC', ['AC'], ['BCA'], 'CA'],
      ['ABC', [''], ['ABCX'], 'X'],
      ['AB', ['ABX', 'ABXW'], ['ABY', 'ABYZ'], 'ABXYWZ'],
      // Both move the same one: it goes where one of them has put it.
      ['ABC', ['BAC'], ['BCA'], null],
    ];
    for (const [from, one, other, both] of cases) {
      two({ effects: list(from) }, (a, b) => {
        for (const ids of one) arrange(a, ids);
        for (const ids of other) arrange(b, ids);
        sync(a, b);
        expect(order(b)).toBe(order(a));
        if (both !== null) expect(order(a), `${from}: ${one} and ${other}`).toBe(both);
        else expect([one[0], other[0]]).toContain(order(a));
        while (a.canUndo) a.undo();
        sync(a, b);
        expect(order(b)).toBe(other[other.length - 1]);
      });
    }
  });

  it('is changed by writing the place of the one that is moved, and of no other', () => {
    const s = withClip({ effects: list('ABCDEF') });
    arrange(s, 'BCDEAF');
    expect(ownKeys(s)).toEqual(['fx.A.at']);
    arrange(s, 'ABCDEF');
    expect(ownKeys(s)).toEqual(['fx.A.at']);
    // Two that came to the same place at the same moment are in order, and are left where they are.
    two({ effects: list('AB') }, (a, b) => {
      arrange(a, 'ABX');
      arrange(b, 'ABY');
      sync(a, b);
      arrange(a, 'ABXYZ');
      expect(ownKeys(a)).toEqual(['fx.X', 'fx.Y', 'fx.Z']);
    });
  });

  it('is kept when there is no number left between two neighbours', () => {
    const s = withClip({ effects: list('AB') });
    for (let i = 0; i < 200; i++) {
      const effects = clipOf(s).effects.toSpliced(-1, 0, blur(i, `n${200 - i}`));
      change(s, { effects });
      expect(clipOf(s).effects).toEqual(effects);
    }
  });

  it('takes a place nobody could have given for none, in either way of writing it', () => {
    for (const at of [1e17, -1e17, 1e308, Infinity, NaN, 1000001, '1', null]) {
      const s = withClip({ effects: list('AB') });
      const map = mapOf(s, 'clips').get(CLIP)!;
      s.doc.transact(() => {
        map.set('fx.A.at', at);
        // One that is in the list has its place from there all the same.
        map.set('fx.B', { ...blur(5, 'B'), at });
        map.set('fx.C', { ...blur(5, 'C'), at });
        map.set('fx.D', { ...blur(5, 'D'), at: 1000000 });
      }, 'remote');
      expect(order(s), String(at)).toBe('ACBD');
      // There is no place behind the last there is, and it can be had all the same.
      change(s, { effects: [...clipOf(s).effects, ...list('XY')] });
      expect(order(s), String(at)).toBe('ACBDXY');
      arrange(s, 'YXDBCA');
      arrange(s, 'YXZDBCA');
      expect(order(open(9, Y.encodeStateAsUpdate(s.doc)))).toBe('YXZDBCA');
    }
  });
});

describe('a mask that two people have to do with', () => {
  const small = mask({ type: 'rect', x: 0.2, y: 0.2, w: 0.3, h: 0.1, feather: 0 });

  it('is gone when one takes it away while the other moves it, and nobody gets one they never saw', () => {
    for (const own of [false, true]) {
      two({ mask: own ? mask({ type: 'rect' }) : small }, (a, b) => {
        if (own) {
          change(a, { mask: small });
          sync(a, b);
          a.undoManager.clear();
        }
        change(a, { mask: null });
        change(b, { mask: { ...clipOf(b).mask!, x: 0.25 } });
        sync(a, b);
        expect(clipOf(a).mask).toBeNull();
        expect(clipOf(b).mask).toBeNull();
        // Back again it is where the other has moved it.
        a.undo();
        sync(a, b);
        expect(clipOf(b).mask).toEqual({ ...small, x: 0.25 });
        a.redo();
        sync(a, b);
        expect(clipOf(b).mask).toBeNull();
      });
    }
  });

  it('is gone when whoever made it takes that back after somebody else has moved it', () => {
    two({}, (a, b) => {
      change(a, { mask: mask({ type: 'rect' }) });
      change(a, { mask: { ...clipOf(a).mask!, w: 0.2 } });
      sync(a, b);
      change(b, { mask: { ...clipOf(b).mask!, x: 0.7 } });
      sync(a, b);
      a.undo();
      a.undo();
      sync(a, b);
      expect(clipOf(b).mask).toBeNull();
      // The next one is made anew, with nothing of the old one in it.
      change(a, { mask: mask() });
      sync(a, b);
      expect(clipOf(b).mask).toEqual(mask());
    });
  });

  it('is left as it is when somebody takes back what they did to the one before it', () => {
    two({ mask: mask() }, (a, b) => {
      change(a, { mask: { ...mask(), rotation: 30, w: 0.2 } });
      change(a, { mask: null });
      sync(a, b);
      change(b, { mask: mask({ type: 'ellipse' }) });
      change(b, { mask: { ...clipOf(b).mask!, x: 0.7 } });
      sync(a, b);
      expect(a.undo().changed).toBe(false);
      sync(a, b);
      expect(clipOf(b).mask).toEqual(mask({ x: 0.7 }));
    });
    // Also when the first had made another in its place, which took the settings of the old one away.
    two({ mask: mask() }, (a, b) => {
      change(a, { mask: { ...mask(), rotation: 30 } });
      change(a, { mask: null });
      change(a, { mask: mask({ type: 'rect' }) });
      sync(a, b);
      change(b, { mask: null });
      change(b, { mask: mask({ feather: 0.4 }) });
      sync(a, b);
      a.undo();
      sync(a, b);
      expect(clipOf(b).mask).toEqual(mask({ feather: 0.4 }));
      expect(clipOf(a)).toEqual(clipOf(b));
    });
  });
});

describe('a transition', () => {
  const wipe: Transition = { type: 'wipe', duration: 10, params: { angle: 0, softness: 0.1 } };
  const slide: Transition = { type: 'slide', duration: 12, params: { angle: 180 } };

  it('is one value: somebody who takes back what they did to one leaves alone what another has put there', () => {
    two({ transIn: wipe }, (a, b) => {
      change(a, { transIn: { ...wipe, duration: 40, params: { angle: 90, softness: 0.9 } } });
      change(a, { transIn: null });
      sync(a, b);
      change(b, { transIn: slide });
      sync(a, b);
      expect(a.undo().changed).toBe(false);
      sync(a, b);
      expect(clipOf(b).transIn).toEqual(slide);
    });
    two({ transIn: wipe }, (a, b) => {
      change(a, { transIn: { ...wipe, duration: 40 } });
      change(a, { transIn: { type: 'push', duration: 40, params: {} } });
      sync(a, b);
      change(b, { transIn: slide });
      sync(a, b);
      expect(a.undo().changed).toBe(false);
      sync(a, b);
      expect(clipOf(b).transIn).toEqual(slide);
      expect(ownKeys(b)).toEqual([]);
    });
  });
});

describe('the keys of the settings', () => {
  it('are these: they are in the documents of people, so none of them may ever be called anything else', () => {
    const keys = (field: string, value: object): string[] => Array.from(settingsOf(field, value).keys());
    const under = (field: string, names: string): string[] => names.split(' ').map((n) => `${field}.${n}`);
    expect(keys('grade', DEFAULT_GRADE)).toEqual(
      under(
        'grade',
        'enabled exposure contrast pivot saturation vibrance temperature tint highlights shadows whites ' +
          'blacks hue lift gamma gain offset curves.m curves.r curves.g curves.b hueSat hueHue lumSat ' +
          'zones.black zones.shadow zones.mid zones.light zones.highlight zones.specular lutId lutIntensity',
      ),
    );
    expect(keys('text', DEFAULT_TEXT)).toEqual(
      under(
        'text',
        'content font size weight italic uppercase color align lineHeight letterSpacing grow boxWidth fitted ' +
          'gradient.enabled gradient.from gradient.to gradient.angle ' +
          'stroke.enabled stroke.color stroke.width ' +
          'shadow.enabled shadow.color shadow.blur shadow.x shadow.y shadow.opacity ' +
          'bg.enabled bg.color bg.opacity bg.padX bg.padY bg.radius ' +
          'animIn.type animIn.duration animOut.type animOut.duration spoken.style spoken.color words',
      ),
    );
    expect(keys('steady', DEFAULT_STEADY)).toEqual(under('steady', 'enabled strength zoom path of'));
    expect(keys('mask', DEFAULT_MASK)).toEqual(under('mask', 'type x y w h rotation feather radius invert'));
    expect(keys('shape', DEFAULT_SHAPE)).toEqual(
      under(
        'shape',
        'kind w h fill fillEnabled gradient.enabled gradient.from gradient.to gradient.angle ' +
          'stroke strokeWidth radius sides',
      ),
    );
    expect(keys('eq', DEFAULT_EQ)).toEqual(under('eq', 'enabled low mid high lowFreq midFreq highFreq'));
    expect(keys('compressor', DEFAULT_COMPRESSOR)).toEqual(
      under('compressor', 'enabled threshold ratio attack release knee makeup'),
    );
    expect(keys('duck', DEFAULT_DUCK)).toEqual(under('duck', 'enabled amount down up'));
  });

  it('hold what was changed and nothing else, whichever setting it is', () => {
    const s = withClip({
      grade: grade(),
      text: text(),
      effects: [blur()],
      keyframes: { x: line(0) },
      mask: mask(),
    });
    const before = flat(s);
    change(s, {
      grade: { ...grade({ exposure: 1 }), curves: { ...DEFAULT_GRADE.curves, r: line2 } },
      text: { ...text(), stroke: { ...DEFAULT_TEXT.stroke, width: 0.2 } },
      effects: [{ ...blur(7), enabled: false }, blur(1, 'F')],
      keyframes: { y: line(1) },
      mask: mask({ x: 0.1 }),
    });
    const { ...after } = flat(s);
    expect(Object.fromEntries(Object.entries(after).filter(([key, value]) => before[key] !== value))).toEqual(
      {
        'grade.exposure': 1,
        'grade.curves.r': line2,
        'text.stroke.width': 0.2,
        'fx.E.enabled': false,
        'fx.E.params.radius': 7,
        'fx.F': { type: 'gaussianBlur', enabled: true, params: { radius: 1 }, at: 1 },
        'kf.x': null,
        'kf.y': line(1),
        'mask.x': 0.1,
      },
    );
    // Set back by hand each is written again, for whoever has set it to something else meanwhile.
    change(s, { mask: mask(), keyframes: {} });
    expect(flat(s)['mask.x']).toBe(DEFAULT_MASK.x);
    expect(ownKeys(s)).not.toContain('kf.y');
    expect(clipOf(s)).toMatchObject({ mask: mask(), keyframes: {} });
    // Of an effect that is removed nothing stays but that it is gone, and that only if the list has it.
    change(s, { effects: [] });
    expect(ownKeys(s).filter((key) => key.startsWith('fx.'))).toEqual(['fx.E']);
    expect(flat(s)['fx.E']).toBeNull();
  });
  const line2: Grade['curves']['r'] = [
    [0, 0.2],
    [1, 1],
  ];

  it('write nothing when nothing is changed', () => {
    const s = withClip({ grade: grade({ exposure: 1 }), effects: [blur()], keyframes: { x: line(0) } });
    change(s, { grade: grade({ exposure: 0.4 }), effects: [blur(9)] });
    let updates = 0;
    s.doc.on('update', () => updates++);
    const c = clipOf(s);
    change(s, structuredClone({ grade: c.grade, effects: c.effects, keyframes: c.keyframes, mask: null }));
    change(s, { text: null, shape: null });
    expect(updates).toBe(0);
    expect(new ProjectStore(s.doc).get()).toEqual(s.get());
    expect(updates).toBe(0);
  });

  it('that are broken cost their own setting and nothing else', () => {
    const s = withClip({ effects: [blur()], keyframes: { x: line(0) } }, 'video');
    const map = mapOf(s, 'clips').get(CLIP)!;
    const broken: Record<string, unknown> = {
      'grade.exposure': 'much',
      'grade.contrast': 0.3,
      'grade.__proto__': 1,
      'grade.curves': 4,
      'grade.curves.m': { x: 1 },
      'grade.lift': [1],
      'grade.nothing.of.it': 2,
      'grade.': 1,
      'kf.__proto__': line(3),
      'kf.y': 'no',
      'kf.opacity': line(0.5),
      'fx.': {},
      'fx.E.params.__proto__': 3,
      'fx.E.params.radius': { wide: true },
      'fx.E.params.more': 2,
      'fx.E.at': 'first',
      'fx.E.color': 'red',
      'fx.Q': 7,
      'fx.R': { type: 3, at: 'x' },
      'fx.S.params.a': 2,
      'transIn.duration': 4,
      'text.content': 'Nobody made a title here',
      'mask.x': 0.1,
      'shape.w': 0.1,
      'unknown.key': 1,
      '.': 1,
    };
    s.doc.transact(() => {
      for (const [key, value] of Object.entries(broken)) map.set(key, value);
      map.set('grade.__proto__', 1);
      map.set('kf.__proto__', line(3));
    }, 'remote');
    const c = clipOf(s);
    expect(c.grade).toEqual(grade({ contrast: 0.3 }));
    expect(c.keyframes).toEqual({ x: line(0), opacity: line(0.5) });
    expect(Object.getPrototypeOf(c.keyframes)).toBe(Object.prototype);
    expect(c.effects).toEqual([{ ...blur(), params: { more: 2 } }]);
    expect(c).toMatchObject({ text: null, mask: null, shape: null, transIn: null });
    expect(({} as { a?: number }).a).toBeUndefined();
    // They can be set over like any other.
    change(s, { grade: grade({ exposure: 0.2 }), effects: [blur(9)] });
    expect(clipOf(s).grade).toEqual(grade({ exposure: 0.2 }));
    expect(clipOf(s).effects).toEqual([blur(9)]);
    // What nobody can read is not taken away for that.
    expect(flat(s)).toMatchObject({ 'fx.Q': 7, 'fx.R': { type: 3, at: 'x' } });
    expect(clipOf(open(5, Y.encodeStateAsUpdate(s.doc)))).toEqual(clipOf(s));
  });

  it('cannot be had by an effect with an id that would be read as something else: it is written whole', () => {
    const s = withClip({ effects: [blur()] });
    change(s, { effects: [blur(9)] });
    expect(ownKeys(s)).toEqual(['fx.E.params.radius']);
    const odd = [[blur(9), blur(2, 'a.b')], [blur(3, 'a.b')], [blur(3), blur(4)], [blur(3, '')]];
    const setWhole = (effects: EffectInstance[]): void => {
      change(s, { effects });
      expect(clipOf(s).effects).toEqual(effects);
      expect(flat(s).effects).toEqual(effects);
      expect(ownKeys(s)).toEqual([]);
    };
    for (const effects of odd) setWhole(effects);
    // Also out of a list that has no such effect, and back to it.
    for (const effects of odd) {
      change(s, { effects: [blur()] });
      expect(clipOf(s).effects).toEqual([blur()]);
      setWhole(effects);
    }
  });

  it('are told from the id of a clip that has a dot in it', () => {
    const s = withClip();
    s.commit(pasteClips(s.get(), [{ ...clipOf(s), id: 'any' }], 200).edits);
    s.commit([{ op: 'addClip', clip: { ...clipOf(s), id: 'a.b', start: 400 } }]);
    s.commit([{ op: 'removeClip', id: 'a.b' }]);
    s.undo();
    expect(s.get().clips['a.b']).toBeDefined();
    expect(schemaOf(s)).toBe(1);
  });
});

describe('what a setting that nobody has set reads as', () => {
  it('is this, in every project there is: whoever changes one of these changes finished work', () => {
    // A grade, an equaliser or a compressor that was begun by changing one setting holds that one and
    // no other. A new default is for something new: it belongs to whoever makes one, not in here.
    expect(DEFAULT_GRADE).toEqual({
      enabled: true,
      exposure: 0,
      contrast: 0,
      pivot: 0.435,
      saturation: 1,
      vibrance: 0,
      temperature: 0,
      tint: 0,
      highlights: 0,
      shadows: 0,
      whites: 0,
      blacks: 0,
      hue: 0,
      lift: [0, 0, 0, 0],
      gamma: [0, 0, 0, 0],
      gain: [0, 0, 0, 0],
      offset: [0, 0, 0, 0],
      curves: { m: IDENTITY_CURVE, r: IDENTITY_CURVE, g: IDENTITY_CURVE, b: IDENTITY_CURVE },
      hueSat: FLAT_CURVE,
      hueHue: FLAT_CURVE,
      lumSat: FLAT_CURVE,
      zones: { black: 0, shadow: 0, mid: 0, light: 0, highlight: 0, specular: 0 },
      lutId: null,
      lutIntensity: 1,
    });
    expect([IDENTITY_CURVE, FLAT_CURVE]).toEqual([
      [
        [0, 0],
        [1, 1],
      ],
      [
        [0, 0.5],
        [1, 0.5],
      ],
    ]);
    expect(DEFAULT_EQ).toEqual({
      enabled: false,
      low: 0,
      mid: 0,
      high: 0,
      lowFreq: 120,
      midFreq: 1200,
      highFreq: 8000,
    });
    expect(DEFAULT_COMPRESSOR).toEqual({
      enabled: false,
      threshold: -18,
      ratio: 3,
      attack: 0.01,
      release: 0.2,
      knee: 6,
      makeup: 0,
    });
  });
});

describe('what has not changed', () => {
  it('is the object it was, also inside a value that is put together out of several', () => {
    const s = withClip({ grade: grade({ exposure: 0.1 }), text: text(), effects: [blur(1), blur(2, 'F')] });
    change(s, { grade: { ...clipOf(s).grade!, contrast: 0.3 }, effects: [blur(3), clipOf(s).effects[1]] });
    const was = clipOf(s);
    change(s, { opacity: 0.5 });
    expect(clipOf(s)).not.toBe(was);
    expect(clipOf(s).grade).toBe(was.grade);
    expect(clipOf(s).effects).toBe(was.effects);
    expect(clipOf(s).text).toBe(was.text);
    // The curves are baked into textures by the objects they are.
    change(s, { grade: { ...clipOf(s).grade!, contrast: 0.4 } });
    expect(clipOf(s).grade).not.toBe(was.grade);
    expect(clipOf(s).grade!.curves).toBe(was.grade!.curves);
    expect(clipOf(s).grade!.hueSat).toBe(was.grade!.hueSat);
    expect(clipOf(s).effects).toBe(was.effects);
    change(s, setEffectParam(clipOf(s), 'E', 'radius', 9));
    expect(clipOf(s).effects[0]).not.toBe(was.effects[0]);
    expect(clipOf(s).effects[1]).toBe(was.effects[1]);
    // News that brings nothing new changes nothing.
    const other = fork(s, 30);
    const now = clipOf(other);
    sync(s, other);
    expect(clipOf(other)).toBe(now);
  });

  it('is so for a track inside a compound clip and on the main timeline', () => {
    const s = withClip({}, 'video');
    const { seq, edits } = done(makeCompound(s.get(), [CLIP], { now: 5 }));
    s.commit(edits);
    const inner = Object.keys(s.get().sequences[seq].tracks)[0];
    const outer = tracksOf(s.get()).audio[0].id;
    for (const id of [inner, outer]) {
      const trackOf = () => Object.values(s.get().sequences).find((q) => q.tracks[id])!.tracks[id];
      s.commit([{ op: 'updateTrack', id, patch: { eq: { ...DEFAULT_EQ, low: 3 } } }]);
      const { eq } = trackOf();
      expect(eq).toEqual({ ...DEFAULT_EQ, low: 3 });
      s.commit([{ op: 'updateTrack', id, patch: { volume: -3 } }]);
      expect(trackOf().volume).toBe(-3);
      expect(trackOf().eq).toBe(eq);
    }
  });
});

describe('copies of a clip whose settings have keys of their own', () => {
  const some = (): ProjectStore => {
    const s = withClip({}, 'video');
    change(s, { grade: grade({ exposure: 0.4 }), keyframes: { x: line(1, 2, 60) }, effects: [blur()] });
    change(s, setEffectParam(clipOf(s), 'E', 'radius', 8));
    expect(ownKeys(s)).toEqual(['fx.E', 'fx.E.params.radius', 'grade.exposure', 'kf.x']);
    return s;
  };

  it('are written whole: the second piece of a split, a paste, a clip that comes back', () => {
    const s = some();
    const was = clipOf(s);
    s.commit(splitClips(s.get(), [CLIP], 30).edits);
    const second = Object.values(s.get().clips).find((c) => c.id !== CLIP)!;
    expect(ownKeys(s, second.id)).toEqual([]);
    expect(flat(s, second.id).grade).toEqual(clipOf(s).grade);
    expect(second.effects[0].params).toEqual({ radius: 8 });
    expect(second.keyframes.x).toHaveLength(2);
    s.commit(trimClips(s.get(), [CLIP], 'start', 10));
    expect(clipOf(s).keyframes.x[0].t).toBe(-10);
    s.undo();
    s.undo();
    expect(Object.keys(s.get().clips)).toEqual([CLIP]);
    expect(clipOf(s)).toEqual(was);
    s.commit(pasteClips(s.get(), [clipOf(s)], 200).edits);
    const pasted = Object.values(s.get().clips).find((c) => c.id !== CLIP)!;
    expect(ownKeys(s, pasted.id)).toEqual([]);
    expect(pasted.grade).toEqual(clipOf(s).grade);
    expect(pasted.effects[0].params).toEqual({ radius: 8 });
  });

  it('are whole in a project file, which knows no such keys and gives them no meaning', () => {
    const s = some();
    const file = serializeProject(s.get());
    expect(file).not.toMatch(/"(?:grade|fx|kf|text)\./);
    expect(JSON.parse(file).schema).toBe(1);
    const read = parseProjectFile(file)!;
    expect(read.clips[CLIP]).toEqual(clipOf(s));
    const made = JSON.parse(file);
    made.project.clips[CLIP]['grade.exposure'] = 5;
    expect(parseProjectFile(JSON.stringify(made))!.clips[CLIP]).toEqual(clipOf(s));
    // Restoring leaves nothing of the settings that were there, and undo has them all again.
    change(s, { grade: grade({ exposure: 0.9, tint: 0.2 }) });
    const before = clipOf(s);
    s.replaceAll(read);
    expect(clipOf(s)).toEqual(read.clips[CLIP]);
    expect(ownKeys(s)).toEqual([]);
    s.undo();
    expect(clipOf(s)).toEqual(before);
  });

  it('go along into a compound clip and out of it, and a version holds them as they are', () => {
    const s = some();
    const was = clipOf(s);
    s.commit(done(makeCompound(s.get(), [CLIP], { now: 5 })).edits);
    const inside = Object.values(s.get().sequences).flatMap((q) => Object.values(q.clips));
    expect(inside.find((c) => c.id === CLIP)).toEqual({ ...was, trackId: expect.any(String) });
    expect(ownKeys(s)).toContain('grade.exposure');
    s.undo();
    expect(clipOf(s)).toEqual(was);
    // A version is the bytes of the document, read by a store like any other.
    const version = Y.encodeStateAsUpdate(s.doc);
    change(s, { grade: null });
    expect(clipOf(open(9, version))).toEqual(was);
    s.replaceAll(open(9, version).get());
    expect(clipOf(s)).toEqual(was);
  });
});

describe('settings at another frame rate', () => {
  it.each([
    ['', 1],
    [', and once only when the change speaks of the clip twice', 2],
  ])('are at the rate of the project whoever set them, also those that another lies over%s', (_, times) => {
    two({ text: text(), keyframes: { x: line(0) } }, (a, b) => {
      const animIn = (duration: number) => ({ ...DEFAULT_TEXT.animIn, duration });
      change(a, { text: { ...clipOf(a).text!, animIn: animIn(20) } });
      change(a, { keyframes: { x: line(5, 1, 20) } });
      sync(a, b);
      const edits = changeFrameRate(b.get(), 60, 1);
      b.commit(times === 1 ? edits : [...edits, ...edits.filter((e) => e.op === 'updateClip')]);
      sync(a, b);
      expect(clipOf(a).text!.animIn.duration).toBe(40);
      expect(clipOf(a).keyframes.x[1].t).toBe(40);
      a.undo();
      a.undo();
      sync(a, b);
      // Not the 15 and the 10 frames they were at the old rate.
      expect(clipOf(b).text!.animIn.duration).toBe(30);
      expect(clipOf(b).keyframes.x).toEqual(line(0, 1, 20));
      b.undo();
      sync(a, b);
      expect(clipOf(a).text!.animIn.duration).toBe(15);
      expect(clipOf(a).keyframes.x).toEqual(line(0));
      expect(schemaOf(a)).toBe(SETTINGS_SCHEMA);
    });
  });
});

describe('a project from before settings had keys of their own', () => {
  // Written by the code from before there were any: a project with one clip, how that code read it,
  // and what somebody did to it with that code, without a connection, under client 501.
  const BEFORE = JSON.parse(
    readFileSync(new URL('./fixtures/before-settings.json', import.meta.url), 'utf8'),
  ) as { start: string; work: string; project: { clips: Record<ID, Clip>; tracks: Record<ID, Track> } };
  const bytes = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64'));
  // What a title says of itself only now, as it is for one that does not say it.
  for (const c of Object.values(BEFORE.project.clips)) {
    if (c.text) c.text = { ...DEFAULT_TEXT, ...c.text };
    c.steady ??= null;
  }

  it('reads as it did, and is not written to for being opened', () => {
    const s = open(9);
    let updates = 0;
    Y.applyUpdate(s.doc, bytes(BEFORE.start), 'remote');
    s.doc.on('update', () => updates++);
    const { clips, tracks } = new ProjectStore(s.doc).get();
    // Whatever has come to a clip or a track since, it has none of.
    const shown = Object.fromEntries(
      Object.values(BEFORE.project.clips).map((c) => [c.id, { ...CLIP_DEFAULTS, ...c }]),
    );
    const were = Object.values(BEFORE.project.tracks).map((t) => [t.id, { ...t, ...TRACK_DEFAULTS }]);
    expect({ clips, tracks }).toEqual({ clips: shown, tracks: Object.fromEntries(were) });
    expect(s.get().clips).toEqual(shown);
    expect(updates).toBe(0);
    expect(schemaOf(s)).toBe(1);
    // The first setting that is changed writes that one, and says the number.
    const before = flat(s);
    change(s, { grade: { ...clipOf(s).grade!, tint: 0.7 } });
    expect(flat(s)).toEqual({ ...before, 'grade.tint': 0.7 });
    expect(schemaOf(s)).toBe(SETTINGS_SCHEMA);
  });

  it('takes in what somebody has done with that code meanwhile, under what has been set since', () => {
    // On either side of the client that did it: the smaller of two loses what both write.
    for (const client of [400, 600]) {
      const s = open(client, bytes(BEFORE.start));
      const c = clipOf(s);
      change(s, { grade: { ...c.grade!, exposure: 1.5, tint: 0.9 } });
      change(s, { text: { ...c.text!, content: 'Since' } });
      change(s, { mask: { ...c.mask!, x: 0.1 } });
      change(s, setEffectParam(clipOf(s), 'E', 'amount', 3));
      change(s, { keyframes: { ...c.keyframes, y: line(2) } });
      const mine = clipOf(s);
      Y.applyUpdate(s.doc, bytes(BEFORE.work), 'remote');
      const both = {
        // They had set Tint as well: what has a key of its own is what counts.
        grade: { ...mine.grade!, contrast: 0.3 },
        text: { ...mine.text!, size: 0.2 },
        mask: { ...mine.mask!, y: 0.6 },
        effects: [
          { ...blur(), params: { radius: 9, amount: 3 } },
          { ...blur(5, 'F'), type: 'glow' },
        ],
        keyframes: { ...mine.keyframes, x: [{ t: 0, v: 0.5, e: 'linear' }] },
      };
      expect(clipOf(s)).toMatchObject(both);
      expect(clipOf(open(9, Y.encodeStateAsUpdate(s.doc)))).toEqual(clipOf(s));
      expect(schemaOf(s)).toBe(SETTINGS_SCHEMA);
      // Taken back, it is what they have.
      while (s.canUndo) expect(s.undo().changed).toBe(true);
      expect(clipOf(s)).toMatchObject({
        grade: { ...c.grade!, contrast: 0.3, tint: 0.2 },
        text: { ...c.text!, size: 0.2 },
        mask: { ...c.mask!, y: 0.6 },
        effects: [blur(9), { ...blur(5, 'F'), type: 'glow' }],
      });
      expect(ownKeys(s)).toEqual([]);
    }
  });
});

describe('the cost of settings', () => {
  it('is bounded: tens of thousands of parameters somebody has put on an effect hold nobody up', () => {
    const s = withClip({ effects: [blur()] });
    const map = mapOf(s, 'clips').get(CLIP)!;
    const many = 20_000;
    s.doc.transact(() => {
      for (let i = 0; i < many; i++) map.set(`fx.E.params.p${i}`, i);
      // And as many effects, all at one place.
      for (let i = 0; i < many / 10; i++) map.set(`fx.F${i}`, { ...blur(i), at: 1 });
    }, 'remote');
    const update = Y.encodeStateAsUpdate(s.doc);
    const time = (work: () => void): number => {
      const from = performance.now();
      work();
      return performance.now() - from;
    };
    let read = s;
    // With a copy of all parameters for each of them this took more than a minute.
    expect(time(() => (read = open(30, update)))).toBeLessThan(5000);
    expect(Object.keys(clipOf(read).effects[0].params)).toHaveLength(many + 1);
    expect(time(() => change(read, { opacity: 0.5 }))).toBeLessThan(5000);
    const effects = clipOf(read).effects.toReversed();
    expect(time(() => change(read, { effects }))).toBeLessThan(5000);
    expect(clipOf(read).effects.map((e) => e.id)).toEqual(effects.map((e) => e.id));
  });

  it('of a gesture is one small value for each step, not the whole grade or title again', () => {
    const s = withClip({ text: text(), grade: grade() });
    for (const step of [
      (i: number) => ({ grade: { ...clipOf(s).grade!, exposure: i / 100 } }),
      (i: number) => ({ text: { ...clipOf(s).text!, content: 'x'.repeat(i / 5) } }),
    ]) {
      let sent = 0;
      const count = (update: Uint8Array): void => void (sent += update.byteLength);
      s.doc.on('update', count);
      for (let i = 1; i <= 100; i++)
        s.commit([{ op: 'updateClip', id: CLIP, patch: step(i) }], { merge: i > 1 });
      s.doc.off('update', count);
      expect(sent).toBeLessThan(6000);
    }
  });
});
