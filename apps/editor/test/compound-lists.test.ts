import { describe, expect, it } from 'vitest';
import {
  addTrack,
  applyEdits,
  DEFAULT_GRADE,
  MAIN,
  makeClip,
  makeTrack,
  ProjectStore,
  removeTrack,
  viewOf,
  type Clip,
  type ClipType,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import * as Y from 'yjs';
import { compoundsOf, hasUnused, posterOf, timesUsed, usesText } from '../src/features/library/compounds';
import {
  chipsOf,
  chipsThatFit,
  compoundFacts,
  nameFits,
  usesIn,
  type ChipFacts,
} from '../src/features/timeline/compoundChips';
import { compoundFit, compoundRefusal } from '../src/features/timeline/compoundDrop';
import { describeClip, describeSelection } from '../src/features/timeline/describe';
import { restoreEdits } from '../src/features/timeline/lostClipEdits';
import { shownBy, usesOf } from '../src/state/sequences';
import type { PoolSort } from '../src/state/ui';
import { compound, plain, staged, storeOf } from './compound-stage';

const well: ChipFacts = {
  missing: false,
  undecodable: false,
  gap: null,
  soundLost: null,
  overlapping: false,
  drift: null,
  speed: null,
  speeds: null,
};

const chipIds = (p: Project, clip: Clip, more: Partial<ChipFacts> = {}) =>
  chipsOf(clip, compoundFacts(p, clip)!, { ...well, ...more }).map((chip) => chip.id);

describe('the chips of a compound clip', () => {
  const { store, seq, pic, snd } = staged();
  const p = store.get();

  it('are for a clip that shows a sequence, which goes by the name of that sequence', () => {
    expect(compoundFacts(p, p.clips.a)).toBeNull();
    expect(compoundFacts(p, p.clips[pic])).toEqual({
      name: 'Scene',
      state: 'ok',
      uses: 1,
      silent: false,
      unheard: false,
      part: null,
    });
    const renamed = applyEdits(p, [{ op: 'updateSequence', id: seq, patch: { name: 'Second scene' } }]);
    const clip = { ...renamed.clips[pic], name: '' };
    expect(compoundFacts(renamed, clip)?.name).toBe('Second scene');
    expect(compoundFacts(renamed, { ...clip, name: 'Intro' })?.name).toBe('Second scene');
    // A sequence that is gone has no name to give, and the clip's own is what is left.
    expect(compoundFacts(p, { ...clip, name: 'Intro', seqId: 'gone' })?.name).toBe('Intro');
    expect(compoundFacts(p, { ...clip, seqId: 'gone' })).toMatchObject({
      name: 'Compound clip',
      state: 'missing',
    });
  });

  it('say of the sound that it is not heard, at any but its normal speed, and never of the picture', () => {
    const patches: Partial<Clip>[] = [{ speed: 0.5 }, { reverse: true }, { freeze: true }, { ramp: [] }];
    expect(chipIds(p, p.clips[snd])).toEqual(['linked']);
    for (const patch of patches) {
      expect(chipIds(p, { ...p.clips[snd], ...patch }), JSON.stringify(patch)).toContain('silent');
      expect(chipIds(p, { ...p.clips[pic], ...patch }), JSON.stringify(patch)).not.toContain('silent');
    }
  });

  it('say what is wrong before what it is, and what it is before what was done to it', () => {
    expect(chipIds(p, p.clips[pic])).toEqual(['linked']);
    const busy: Clip = {
      ...p.clips[snd],
      speed: 2,
      effects: [{ id: 'e', type: 'blur', enabled: true, params: {} } as never],
      grade: { ...DEFAULT_GRADE, enabled: true },
    };
    const twice = applyEdits(p, [
      { op: 'addClip', clip: { ...p.clips[pic], id: 'again', start: 900, linkId: 'l2' } },
    ]);
    expect(
      chipsOf(busy, compoundFacts(twice, busy)!, {
        ...well,
        missing: true,
        undecodable: true,
        overlapping: true,
        soundLost: 'rest',
        drift: { text: '+5', tip: 'Out of sync' },
        speed: '200%',
      }).map((chip) => chip.id),
    ).toEqual([
      'offline',
      'overlap',
      'sync',
      'silent',
      'lost',
      'speed',
      'uses',
      'linked',
      'effects',
      'graded',
    ]);
    // Without a sequence there is one thing to say of it, not two for the same fault.
    expect(chipIds(p, { ...p.clips[pic], seqId: 'gone', linkId: null }, { missing: true })).toEqual([
      'missing',
    ]);
    expect(chipIds(viewOf(p, seq), { ...p.clips[pic], linkId: null })).toEqual(['loop']);
  });

  it('say of a file inside that somebody is sending how far it is, and not that anything is wrong', () => {
    const more = { ...well, arrival: { who: 'Ada', percent: 35 } };
    const [chip] = chipsOf(p.clips[pic], compoundFacts(p, p.clips[pic])!, more);
    expect(chip.id).toBe('arriving');
    expect(chip.texts).toEqual(['Uploading, 35%', '35%', '']);
    expect(chip.tip).toBe('Ada is uploading a file inside this compound clip, 35%.');
    expect(chip.warn).toBeFalsy();
  });

  it('each have a sentence, and the ones that are wrong are marked as that', () => {
    const chips = chipsOf(
      p.clips[snd],
      { name: 'x', state: 'empty', uses: 3, silent: true, unheard: false, part: null },
      {
        ...well,
        undecodable: true,
        soundLost: 'stretch',
        overlapping: true,
        speed: '50%',
      },
    );
    for (const chip of chips) {
      expect(chip.tip.length, chip.id).toBeGreaterThan(20);
      expect(chip.tip, chip.id).toMatch(/\.$/);
    }
    expect(chips.filter((chip) => chip.warn).map((chip) => chip.id)).toEqual(['overlap', 'silent', 'lost']);
    expect(chips.find((chip) => chip.id === 'uses')?.texts).toEqual(['×3']);
  });

  it('go one after the other from the last as the clip gets smaller, and come back the same way', () => {
    const chips = chipsOf(
      { ...p.clips[snd], speed: 2 },
      { name: 'x', state: 'ok', uses: 2, silent: true, unheard: false, part: null },
      { ...well, overlapping: true, speed: '200%' },
    );
    let before: ReturnType<typeof chipsThatFit> = [];
    for (let width = 0; width <= 600; width++) {
      const shown = chipsThatFit(chips, width);
      // Always the first so many of the ranking; and a wider clip shows no fewer, and no less of any.
      expect(shown.map((chip) => chip.id)).toEqual(chips.slice(0, shown.length).map((chip) => chip.id));
      expect(shown.length).toBeGreaterThanOrEqual(before.length);
      // Only the worst of them may take the room of the name; the others leave it some.
      if (shown.length > 1) expect(nameFits(shown, width), `the name at ${width}`).toBe(true);
      before.forEach((chip, i) =>
        expect(shown[i].text.length, `${chip.id} at ${width}`).toBeGreaterThanOrEqual(chip.text.length),
      );
      before = shown;
    }
    expect(before.map((chip) => chip.text)).toEqual(chips.map((chip) => chip.texts[0]));
    expect(chipsThatFit(chips, 20)).toEqual([]);
    // The least there is room for is the sign of the worst of them, without its word.
    const least = Array.from({ length: 200 }, (_, w) => chipsThatFit(chips, w)).find((s) => s.length)!;
    expect(least).toMatchObject([{ id: 'overlap', text: '', warn: true }]);
  });

  it('leave the name out where less than a letter of it would show', () => {
    expect(nameFits([], 5)).toBe(true);
    expect(nameFits([{ text: '' }], 60)).toBe(false);
    expect(nameFits([{ text: '' }], 90)).toBe(true);
    expect(nameFits([{ text: 'No sound at this speed' }], 90)).toBe(false);
  });
});

describe('how often a compound clip is used', () => {
  /** `ways` compound clips, each of them shown twice, once with its sound linked and once without. */
  const many = (ways: number, films: number): Project => {
    const { store } = staged();
    const clip = (id: ID, type: ClipType, start: number, patch: Partial<Clip> = {}): Edit => ({
      op: 'addClip',
      clip: makeClip(type, type === 'audio' ? 'a1' : 'v1', { id, start, duration: 4, ...patch }),
    });
    const edits: Edit[] = [];
    for (let i = 0; i < ways; i++) {
      edits.push({ op: 'addSequence', sequence: { id: `s${i}`, name: `S ${i}`, createdAt: i } });
      const both = { seqId: `s${i}`, linkId: `l${i}` };
      edits.push(clip(`p${i}`, 'video', 5000 + i * 10, both), clip(`q${i}`, 'audio', 5000 + i * 10, both));
      edits.push(clip(`r${i}`, 'video', 9000 + i * 10, { seqId: `s${i}` }));
    }
    for (let i = 0; i < films; i++) edits.push(clip(`f${i}`, 'solid', 20000 + i * 10));
    store.commit(edits);
    return store.get();
  };

  it('is counted for all of them as it is for one', () => {
    const p = many(6, 0);
    const all = Object.values(p.sequences).filter((s) => s.id !== MAIN);
    expect(all.length).toBeGreaterThan(5);
    expect(all.map((s) => usesIn(p, s.id))).toEqual(all.map((s) => usesOf(p, s.id)));
    expect(usesIn(p, 's3')).toBe(2);
    expect(usesIn(p, 'gone')).toBe(0);
    // As a property of the clips it leaves none out for a name that every object has.
    expect(usesIn(p, 'constructor')).toBe(0);
  });

  it('takes one look at the clips of the timeline that a drag changes, however many ask', () => {
    const p = many(40, 400);
    /** The project with the clips of its main timeline replaced, which count how often they are gone through. */
    let walks = 0;
    const watched: Project = {
      ...p,
      clips: new Proxy(
        { ...p.clips },
        {
          ownKeys: (clips) => {
            walks++;
            return Reflect.ownKeys(clips);
          },
        },
      ),
    };
    for (let i = 0; i < 40; i++) expect(usesIn(watched, `s${i}`)).toBe(2);
    expect(walks).toBe(1);
    expect(timesUsed(watched, 's7')).toBe(2);
    expect(hasUnused(watched, [])).toBe(false);
    expect(walks).toBe(1);
  });

  it('goes through what is in use once, however many ask, with clips waiting for a track as well', () => {
    const p = many(40, 0);
    let looks = 0;
    const watched: Project = {
      ...p,
      sequences: new Proxy(p.sequences, {
        get: (all, id, receiver) => {
          looks++;
          return Reflect.get(all, id, receiver);
        },
      }),
    };
    const waiting = [makeClip('video', 'gone', { id: 'w', seqId: 's3', start: 0, duration: 4 })];
    expect(timesUsed(watched, 's3', waiting)).toBe(3);
    const once = looks;
    for (let i = 4; i < 40; i++) expect(timesUsed(watched, `s${i}`, waiting)).toBe(2);
    expect(looks - once).toBeLessThan(2 * 40);
  });
});

describe('a compound clip in words', () => {
  const { store, seq, pic, snd } = staged();
  const p = store.get();
  const said = (on: Project, clip: Clip) =>
    describeClip(clip, 'V1', on.settings, {}, compoundFacts(on, clip));

  it('is its name and that it is one, and what keeps it from showing anything', () => {
    expect(said(p, p.clips[pic])).toBe('Scene, compound clip, V1, 0:06.20 to 0:10.20');
    expect(said(p, { ...p.clips[pic], seqId: 'gone' })).toContain('its contents are missing');
    expect(said(viewOf(p, seq), p.clips[pic])).toContain('placed inside itself, shows nothing');
    expect(said(p, { ...p.clips[snd], speed: 2 })).toContain('silent at this speed');
    const twice = applyEdits(p, [
      { op: 'addClip', clip: { ...p.clips[pic], id: 'again', start: 900, linkId: 'l2' } },
      { op: 'addClip', clip: { ...p.clips[snd], id: 'again too', start: 900, linkId: 'l2' } },
    ]);
    // Its two halves are one use.
    expect(said(twice, twice.clips[pic])).toMatch(/, shown by 2 clips$/);
    store.commit(['b', 'c', 't', 's'].map((id) => ({ op: 'removeClip', id })));
    expect(said(store.get(), store.get().clips[pic])).toContain('nothing inside');
  });

  it('is one thing when both halves are selected', () => {
    expect(describeSelection(p, [pic, snd])).toBe(
      'Scene, compound clip, V1, 0:06.20 to 0:10.20, with its linked clip',
    );
  });
});

describe('the compound clips in the media pool', () => {
  const INNER = 'data:image/jpeg;base64,aW5uZXI=';
  const OUTER = 'data:image/jpeg;base64,b3V0ZXI=';

  it('are listed with the newest first, and none are where there is none', () => {
    expect(compoundsOf(plain())).toEqual([]);
    expect(hasUnused(plain(), [])).toBe(false);
    const add = (id: ID, name: string, createdAt: number): Edit => ({
      op: 'addSequence',
      sequence: { id, name, createdAt },
    });
    const p = applyEdits(plain(), [add('x', 'Old', 1), add('y', 'Beta', 5), add('z', 'Alpha', 5)]);
    expect(compoundsOf(p)).toEqual([
      { seq: 'z', name: 'Alpha' },
      { seq: 'y', name: 'Beta' },
      { seq: 'x', name: 'Old' },
    ]);
    // Sorted with the files of the pool: by name, and the longest first. They have no date.
    const names = (by: PoolSort) => compoundsOf(p, by).map((c) => c.name);
    expect(names('name')).toEqual(['Alpha', 'Beta', 'Old']);
    expect(names('date')).toEqual(names('added'));
    const track = { ...makeTrack('video', 0), id: 'in x', seq: 'x' };
    const longer = applyEdits(p, [
      { op: 'addTrack', track },
      { op: 'addClip', clip: makeClip('text', track.id, { start: 500, duration: 20 }) },
    ]);
    expect(compoundsOf(longer, 'length').map((c) => c.name)).toEqual(['Old', 'Alpha', 'Beta']);
    expect(hasUnused(p, [])).toBe(true);
  });

  it('count the clips that show them, and are unused where only an unused one has them', () => {
    const { store, seq, pic, snd } = staged();
    expect(timesUsed(store.get(), seq)).toBe(1);
    const outer = compound(store, [pic, snd, 'a'], 'Outer');
    expect(timesUsed(store.get(), seq)).toBe(1);
    expect(timesUsed(store.get(), outer.seq)).toBe(1);
    expect(hasUnused(store.get(), [])).toBe(false);
    // The one that holds the other goes off the timeline: nothing shows either any more.
    store.commit(outer.created.map((id) => ({ op: 'removeClip', id })));
    expect(timesUsed(store.get(), outer.seq)).toBe(0);
    expect(timesUsed(store.get(), seq)).toBe(0);
    expect(hasUnused(store.get(), [])).toBe(true);
    // One that is open is not up for deletion, and neither is what is inside it.
    expect(hasUnused(store.get(), [seq])).toBe(true);
    expect(hasUnused(store.get(), [outer.seq])).toBe(false);
    expect(hasUnused(store.get(), ['gone'])).toBe(true);
    expect([0, 1, 2, 12].map(usesText)).toEqual(['Unused', 'Used once', 'Used 2 times', 'Used 12 times']);
    // The same seen from inside one of them.
    expect(timesUsed(viewOf(store.get(), seq), seq)).toBe(0);
  });

  it('are in use for as long as a clip that has lost its track shows them', () => {
    const { store, seq, pic, snd } = staged();
    const outer = compound(store, [pic, snd], 'Outer');
    const halves = outer.created.map((id) => store.get().clips[id]);
    store.commit(outer.created.map((id) => ({ op: 'removeClip', id })));
    const p = store.get();
    const [picture] = halves;
    // One half of it waits for a track, or both: one use, of the outer one and of what is in that.
    for (const lost of [[picture], halves]) {
      expect(timesUsed(p, outer.seq, lost)).toBe(1);
      expect(timesUsed(p, seq, lost)).toBe(1);
      expect(usesOf(p, outer.seq, lost)).toBe(1);
      expect(hasUnused(p, shownBy(lost))).toBe(false);
    }
    // A half that waits while the other is on the timeline makes no second use.
    store.undo();
    const back = store.get();
    expect(timesUsed(back, outer.seq, [picture])).toBe(1);
    expect(timesUsed(back, outer.seq, [{ ...picture, id: 'other', linkId: null }])).toBe(2);
    // A clip that shows no compound clip is none of their business.
    expect(shownBy([...halves, p.clips.a])).toEqual([outer.seq]);
  });

  it('go by the poster of the first film or still that is seen in them', () => {
    const { store, seq } = staged();
    expect(posterOf(store.get(), seq)).toBeNull();
    store.commit([{ op: 'updateAsset', id: 'inner', patch: { thumb: INNER } }]);
    expect(posterOf(store.get(), seq)).toBe(INNER);
    store.commit([
      { op: 'updateAsset', id: 'outer', patch: { thumb: OUTER } },
      { op: 'updateClip', id: 'b', patch: { assetId: 'outer' } },
    ]);
    expect(posterOf(store.get(), seq)).toBe(OUTER);
    // It begins with a gap in its films, where only the title is: the first one behind that.
    store.commit([{ op: 'removeClip', id: 'b' }]);
    expect(posterOf(store.get(), seq)).toBe(INNER);
    store.commit([{ op: 'removeClip', id: 'c' }]);
    expect(posterOf(store.get(), seq)).toBeNull();
    expect(posterOf(store.get(), 'gone')).toBeNull();
  });
});

describe('a compound clip that is dropped on the timeline', () => {
  it('is as long there as what is inside, and is refused where it would come round to itself', () => {
    const { store, seq, pic, snd } = staged();
    expect(compoundFit(store.get(), seq)).toEqual({
      refused: null,
      frames: 120,
      picture: true,
      sound: true,
    });
    // Asked once for a project, however far the pointer goes.
    expect(compoundFit(store.get(), seq)).toBe(compoundFit(store.get(), seq));
    const inside = viewOf(store.get(), seq);
    expect(compoundFit(inside, seq).refused).toMatch(/inside itself/);
    const outer = compound(store, [pic, snd], 'Outer');
    expect(compoundFit(viewOf(store.get(), seq), outer.seq).refused).toMatch(/inside itself/);
    expect(compoundFit(viewOf(store.get(), outer.seq), seq).refused).toBeNull();
    expect(compoundFit(store.get(), 'gone').refused).toBeTruthy();
  });

  it('is refused by a locked track, by its name or by its label, and by no other', () => {
    const { store, seq } = staged();
    const lane = (locked: boolean, name = '') => ({
      track: { ...makeTrack('video', 0), name, locked },
      label: 'V1',
    });
    const p = store.get();
    expect(compoundRefusal(p, seq, null)).toBeNull();
    expect(compoundRefusal(p, seq, lane(false))).toBeNull();
    expect(compoundRefusal(p, seq, lane(true))).toBe('Unlock V1 first.');
    expect(compoundRefusal(p, seq, lane(true, 'Main camera'))).toBe('Unlock Main camera first.');
    // What can go nowhere says so on a locked track too.
    expect(compoundRefusal(viewOf(p, seq), seq, lane(true))).toMatch(/inside itself/);
  });
});

describe('clips that lost their track, given one again from inside a compound clip', () => {
  /** `lost`, put on a track of the main timeline by one person while another removed that track. */
  function mislaid(clip: (track: ID, seq: ID) => Clip) {
    const mine = storeOf(plain());
    const { seq } = compound(mine, ['b', 'c', 't', 's'], 'Scene');
    const theirs = new ProjectStore(new Y.Doc());
    const sync = () => {
      Y.applyUpdate(theirs.doc, Y.encodeStateAsUpdate(mine.doc), 'remote');
      Y.applyUpdate(mine.doc, Y.encodeStateAsUpdate(theirs.doc), 'remote');
    };
    const added = addTrack(mine.get(), 'video');
    mine.commit(added.edits);
    sync();
    mine.commit(removeTrack(mine.get(), added.trackId));
    theirs.commit([{ op: 'addClip', clip: clip(added.trackId, seq) }]);
    sync();
    return { mine, theirs, sync, seq };
  }

  it('come back on the timeline that is open, for everyone, as one step', () => {
    const { mine, theirs, sync, seq } = mislaid((track) =>
      makeClip('solid', track, { id: 'lost', start: 40, duration: 25 }),
    );
    mine.look(seq);
    expect(mine.hiddenClips().map((c) => c.id)).toEqual(['lost']);
    mine.commit(restoreEdits(mine.get(), mine.hiddenClips()));
    sync();
    expect(mine.get().clips.lost).toMatchObject({ start: 40, duration: 25 });
    expect(theirs.get().clips.lost).toBeUndefined();
    expect(viewOf(theirs.get(), seq).clips.lost).toMatchObject({ start: 40, duration: 25 });
    expect(theirs.hiddenClips()).toEqual([]);
    mine.undo();
    expect(mine.hiddenClips().map((c) => c.id)).toEqual(['lost']);
  });

  it('come back on the main timeline where they show the very one that is open', () => {
    const { mine, seq } = mislaid((track, shown) =>
      makeClip('video', track, { id: 'lost', start: 700, duration: 25, seqId: shown }),
    );
    mine.look(seq);
    mine.commit(restoreEdits(mine.get(), mine.hiddenClips()));
    expect(mine.hiddenClips()).toEqual([]);
    expect(mine.get().clips.lost).toBeUndefined();
    const main = viewOf(mine.get(), MAIN);
    expect(main.clips.lost).toMatchObject({ start: 700, seqId: seq });
  });
});
