import { describe, expect, it } from 'vitest';
import {
  ASSET_DEFAULTS,
  atOnce,
  clipEnd,
  clipsOnTrack,
  DEFAULT_TEXT,
  makeClip,
  makeTrack,
  ProjectStore,
  readScript,
  type Clip,
  type Edit,
  type ID,
  type Spans,
  type Steps,
} from '@tandem/core';
import type { Session } from '../src/session/session';
import { CAPTION_TRACK } from '../src/state/edits';
import {
  captionsFromText,
  hearCaptions,
  moveCaption,
  tapAlong,
  voiceTracks,
  type TextCaptionHost,
} from '../src/state/textCaptions';

/** What a session has is what is asked for. */
const ofSession: (s: Session) => TextCaptionHost = (s) => s;
void ofSession;

const SENTENCES = [
  'Hello and welcome to my kitchen.',
  'Today we bake a very simple bread.',
  'You need flour, water and salt.',
  'Nothing else belongs in it.',
  'Put it all in a bowl and stir.',
  'Then wait for about an hour.',
  'After that it goes into the oven.',
  'And now you can cut the first slice.',
];
const TEXT = SENTENCES.join(' ');

/** The sentences, said one after another from the second `begins` of a file on, with 0.8 seconds between them. */
function spoken(sentences: readonly string[], begins = 1): Spans {
  let at = begins;
  return sentences.map((text) => {
    const words = readScript(text).blocks.flatMap((b) => b.words);
    const span = [at, at + 0.19 * words.reduce((sum, w) => sum + w.length, 0)] as const;
    at = span[1] + 0.8;
    return span;
  });
}
const SAID = spoken(SENTENCES);
/** The frames of the timeline at which they begin: the voice lies at frame 60, from the beginning of its file. */
const BEGINS = SAID.map(([from]) => Math.round(60 + 30 * from));

const file = (id: ID) => ({
  ...ASSET_DEFAULTS,
  id,
  name: `${id}.wav`,
  kind: 'audio' as const,
  duration: 60,
  hasAudio: true,
});
const track = (id: ID, order: number, init: object = {}) => ({
  ...makeTrack(id[0] === 'a' ? ('audio' as const) : ('video' as const), order),
  id,
  ...init,
});
const clip = (id: ID, trackId: ID, start: number, duration: number, init: Partial<Clip> = {}): Clip =>
  makeClip(trackId[0] === 'a' ? 'audio' : 'video', trackId, { id, start, duration, ...init });

interface Seat extends TextCaptionHost {
  role: 'editor' | 'viewer';
  asked: ID[][];
  known: boolean;
  lost: ID[];
}

/** The voice is on `a1` and marked as one, music on `a2`. */
function seat(talk: Spans = SAID, edits: Edit[] = []): Seat {
  const heard: Record<ID, Spans> = { voice: talk, song: [] };
  const of = (id: ID): Spans | null => (s.known ? (heard[id] ?? null) : null);
  const s: Seat = {
    role: 'editor',
    asked: [],
    known: true,
    lost: [],
    store: new ProjectStore(),
    getMeta: () => ({ role: s.role }),
    speech: {
      known: of,
      said: of,
      talk: of,
      unheard: (id) => s.lost.includes(id),
      whyUnheard: (id) => (s.lost.includes(id) ? 'away' : null),
      ready: async (ids, signal) => {
        signal?.throwIfAborted();
        s.asked.push([...ids]);
        s.known = true;
      },
      progress: () => 0.5,
      subscribe: (told) => {
        told();
        return () => {};
      },
    },
  };
  s.store.commit([
    { op: 'settings', patch: { fpsNum: 30, fpsDen: 1, width: 1920, height: 1080 } },
    ...[track('v1', 0), track('a1', 0, { speech: true }), track('a2', 1)].map((t): Edit => ({
      op: 'addTrack',
      track: t,
    })),
    ...['voice', 'song'].map((id): Edit => ({ op: 'addAsset', asset: file(id) })),
    { op: 'addClip', clip: clip('said', 'a1', 60, 1500, { assetId: 'voice' }) },
    { op: 'addClip', clip: clip('music', 'a2', 0, 1700, { assetId: 'song' }) },
    ...edits,
  ]);
  s.store.undoManager.clear();
  return s;
}

const VOICE = { tracks: ['a1'] };
const starts = (s: TextCaptionHost, ids: readonly ID[]): number[] =>
  ids.map((id) => s.store.get().clips[id].start);
const texts = (s: TextCaptionHost, ids: readonly ID[]): string[] =>
  ids.map((id) => s.store.get().clips[id].text!.content.replace('\n', ' '));
/** How far the captions that begin a sentence are from where it is said, in frames. */
const off = (s: TextCaptionHost, ids: readonly ID[], sentences = SENTENCES, begins = BEGINS): number[] =>
  texts(s, ids).flatMap((text, i) => {
    const k = sentences.findIndex((x) => x.startsWith(text) || text.startsWith(x));
    return k < 0 ? [] : [Math.abs(starts(s, ids)[i] - begins[k])];
  });

describe('listening to the voice', () => {
  it('offers the tracks with sound, and says on which somebody most likely speaks', () => {
    expect(voiceTracks(seat()).map(({ id, likely }) => [id, likely])).toEqual([
      ['a1', true],
      ['a2', false],
    ]);
  });

  it('listens to the files of the voice alone, says how far it is, and can be given up', async () => {
    // Somebody else who speaks beside it does not matter here.
    const s = seat(SAID, [{ op: 'updateTrack', id: 'a2', patch: { speech: true } }]);
    s.known = false;
    expect(atOnce(captionsFromText(s, { text: TEXT, ...VOICE }))).toMatchObject({
      done: false,
      said: 'The sound is still being listened to.',
    });
    const parts: number[] = [];
    await hearCaptions(s, VOICE, { onProgress: (part) => parts.push(part) });
    expect([s.asked, parts]).toEqual([[['voice']], [0.5]]);
    expect(atOnce(captionsFromText(s, { text: TEXT, ...VOICE })).done).toBe(true);
    s.known = false;
    const given = new AbortController();
    given.abort();
    await expect(hearCaptions(s, VOICE, { signal: given.signal })).rejects.toThrow();
    expect(s.asked).toHaveLength(1);
  });
});

describe('captions from a text', () => {
  it('are laid under the voice on a track of their own, in one step', () => {
    const s = seat();
    const before = s.store.get();
    const got = atOnce(captionsFromText(s, { text: TEXT, ...VOICE }));
    const p = s.store.get();
    expect(got).toMatchObject({ done: true, unsure: [] });
    expect(got.said).toBe(`Added ${got.clips.length} captions, lined up roughly with the voice.`);
    expect(texts(s, got.clips).join(' ')).toBe(TEXT);
    const found = off(s, got.clips);
    expect(found.length).toBeGreaterThan(5);
    for (const by of found) expect(by).toBeLessThan(8);

    const { trackId } = p.clips[got.clips[0]];
    expect(p.tracks[trackId].name).toBe(CAPTION_TRACK);
    expect(clipsOnTrack(p, trackId).map((c) => c.id)).toEqual(got.clips);
    // It looks as a caption does, and can be read in front of any picture.
    expect(p.clips[got.clips[0]]).toMatchObject({
      type: 'text',
      text: { bg: { enabled: true }, grow: 'up' },
    });
    s.store.undo();
    expect(s.store.get().clips).toEqual(before.clips);
    expect(s.store.get().tracks).toEqual(before.tracks);
  });

  it('end with the film, and leave no black pictures behind it', () => {
    // The film is cut off right behind the last word, as it is when its pauses have been taken out.
    const over = Math.round(60 + 30 * SAID[SAID.length - 1][1]) + 2;
    const cut = ['said', 'music'].map((id): Edit => ({
      op: 'updateClip',
      id,
      patch: { duration: over - (id === 'said' ? 60 : 0) },
    }));
    const s = seat(SAID, cut);
    const end = () => Math.max(...Object.values(s.store.get().clips).map(clipEnd));
    const { clips } = atOnce(captionsFromText(s, { text: TEXT, ...VOICE }));
    expect(end()).toBe(over);
    atOnce(moveCaption(s, clips[1], starts(s, clips)[1] + 20, VOICE));
    expect(end()).toBe(over);
  });

  it('know when each of their words is said, so that these can light up', () => {
    const s = seat();
    const { clips } = atOnce(captionsFromText(s, { text: TEXT, ...VOICE }));
    for (const id of clips) {
      const { duration, text } = s.store.get().clips[id];
      const words = text!.words!;
      expect(words.map(([, word]) => word).join(' ')).toBe(text!.content.replace('\n', ' '));
      expect(words[0][0]).toBe(0);
      words.forEach(([at], i) => i && expect(at).toBeGreaterThan(words[i - 1][0]));
      expect(words.at(-1)![0]).toBeLessThan(duration);
    }
  });

  it('are broken into shorter lines in a frame that is upright', () => {
    const upright = seat(SAID, [{ op: 'settings', patch: { width: 1080, height: 1920 } }]);
    const longest = (s: Seat): number =>
      Math.max(
        ...atOnce(captionsFromText(s, { text: TEXT, ...VOICE }))
          .clips.flatMap((id) => s.store.get().clips[id].text!.content.split('\n'))
          .map((line) => line.length),
      );
    const [wide, tall] = [longest(seat()), longest(upright)];
    expect(wide).toBeLessThanOrEqual(42);
    expect(tall).toBeLessThan(wide);
    expect(tall).toBeGreaterThan(10);
  });

  it('go to the part that is marked, and stay in it', () => {
    const s = seat();
    // The third to the fifth sentence.
    const part = { from: BEGINS[2] - 10, to: BEGINS[5] - 10 };
    const got = atOnce(captionsFromText(s, { text: SENTENCES.slice(2, 5).join(' '), ...VOICE, ...part }));
    expect(got.done).toBe(true);
    for (const by of off(s, got.clips)) expect(by).toBeLessThan(8);
    const p = s.store.get();
    for (const id of got.clips) {
      expect(p.clips[id].start).toBeGreaterThanOrEqual(part.from);
      expect(clipEnd(p.clips[id])).toBeLessThanOrEqual(part.to + 60);
    }
    expect(atOnce(captionsFromText(s, { text: TEXT, ...VOICE, from: 1600, to: 1650 }))).toMatchObject({
      done: false,
      said: 'There is no sound in this part. Mark the part in which the text is said.',
    });
  });

  it('say what is lost, and what is not in its place', () => {
    const named = atOnce(
      captionsFromText(seat(), { text: `ANNA: ${TEXT}\nBEN: Thank you, Anna.`, ...VOICE }),
    );
    expect(named.said).toContain('The names ANNA and BEN are left out.');
    const long = atOnce(captionsFromText(seat(SAID.slice(0, 2)), { text: `${TEXT} ${TEXT}`, ...VOICE }));
    expect(long.said).toContain('The text is longer than what is said here, so many are in the wrong place.');
    const short = atOnce(captionsFromText(seat(), { text: SENTENCES[0], ...VOICE }));
    expect(short.said).toContain(
      'Much more is said here than the text has. Mark the part it belongs to and try again.',
    );
    const nobody = seat([]);
    const spread = atOnce(captionsFromText(nobody, { text: TEXT, ...VOICE }));
    expect(spread.said).toBe(
      `Added ${spread.clips.length} captions. Nobody was heard speaking, so they are spread evenly.`,
    );
    const tight = atOnce(
      captionsFromText(seat([]), { text: `${TEXT} ${TEXT}`, ...VOICE, from: 60, to: 360 }),
    );
    expect(tight.said).toContain('The text is too long for this part, so they pass too quickly.');
    const p = nobody.store.get();
    expect(p.clips[spread.clips[0]].start).toBeLessThan(120);
    expect(clipEnd(p.clips[spread.clips[spread.clips.length - 1]])).toBeGreaterThan(1300);
  });

  it('are not made where that makes no sense, and the reason is said', () => {
    const s = seat();
    const before = s.store.get();
    const said = (text: string, tracks: ID[] = ['a1']): string => {
      const got = atOnce(captionsFromText(s, { text, tracks }));
      expect(got).toMatchObject({ done: false, clips: [], unsure: [] });
      return got.said;
    };
    expect(said(' \n—')).toBe('Paste the text that is said first.');
    expect(said('1\n00:00:01,000 --> 00:00:02,000\nHello\n')).toBe(
      'This text has times already. Save it as an .srt file and import that: its times are kept.',
    );
    expect(said(TEXT, ['v1'])).toBe('No sound is heard on this track. Choose the one with the voice.');
    s.lost = ['voice'];
    expect(said(TEXT)).toBe('“voice.wav” is not here. Try again when the file is here.');
    s.lost = [];
    s.role = 'viewer';
    expect(said(TEXT)).toMatch(/view/i);
    expect(s.store.get()).toBe(before);
  });
});

describe('putting captions right', () => {
  /** Captions as they were made, and all of them from the third sentence on two seconds late. */
  function late(): { s: Seat; ids: ID[]; first: ID; right: number[] } {
    const s = seat();
    const { clips: ids } = atOnce(captionsFromText(s, { text: TEXT, ...VOICE }));
    const right = starts(s, ids);
    const k = texts(s, ids).findIndex((t) => t.startsWith('You need'));
    s.store.commit(
      ids.slice(k).map((id): Edit => ({
        op: 'updateClip',
        id,
        patch: { start: s.store.get().clips[id].start + 60 },
      })),
    );
    s.store.undoManager.clear();
    return { s, ids, first: ids[k], right };
  }
  const near = (s: Seat, ids: readonly ID[], right: readonly number[], within: number): void =>
    starts(s, ids).forEach((start, i) => expect(Math.abs(start - right[i])).toBeLessThan(within));

  it('by moving one lines up those behind it, in one step', () => {
    const { s, ids, first, right } = late();
    const wrong = starts(s, ids);
    const k = ids.indexOf(first);
    // Another text on the same track, long after this one.
    const { trackId } = s.store.get().clips[first];
    const title = makeClip('text', trackId, {
      id: 'title',
      start: 5000,
      duration: 60,
      text: { ...DEFAULT_TEXT, content: 'The end' },
    });
    s.store.commit([{ op: 'addClip', clip: title }]);
    s.store.undoManager.clear();
    const got = atOnce(moveCaption(s, first, right[k], VOICE));
    expect(got.done).toBe(true);
    expect(got.said).toBe(`Moved the caption and lined up ${got.clips.length - 1} others anew.`);
    expect(got.clips).toEqual(ids.slice(k));
    expect(starts(s, [first])).toEqual([right[k]]);
    near(s, ids, right, 8);
    expect(starts(s, ['title'])).toEqual([5000]);
    s.store.undo();
    expect(starts(s, ids)).toEqual(wrong);
  });

  it('goes by what has been changed while it was being worked out', () => {
    /** The first steps, then what somebody does, and the rest. */
    const amid = <T>(steps: Steps<T>, change: () => void): T => {
      for (let i = 0; i < 5; i++) expect(steps.next().done).toBe(false);
      change();
      return atOnce(steps);
    };
    // The voice is moved on by two seconds while captions are made for it.
    const s = seat();
    const later = (by: number) => () =>
      s.store.commit([{ op: 'updateClip', id: 'said', patch: { start: 60 + by } }]);
    const made = amid(captionsFromText(s, { text: TEXT, ...VOICE }), later(60));
    const there = BEGINS.map((at) => at + 60);
    for (const d of off(s, made.clips, SENTENCES, there)) expect(d).toBeLessThan(6);
    // One is moved, and meanwhile the last one is removed and another is put in its place.
    const [first, second] = made.clips;
    const last = made.clips.at(-1)!;
    const certain = new Set<ID>();
    const was = starts(s, made.clips);
    const moved = amid(moveCaption(s, first, was[0] + 15, { ...VOICE, certain: () => certain }), () => {
      s.store.commit([{ op: 'removeClip', id: last }]);
      certain.add(second);
    });
    expect(moved).toMatchObject({ done: true, said: 'Moved the caption.', clips: [first] });
    expect(starts(s, made.clips.slice(0, -1))).toEqual([was[0] + 15, ...was.slice(1, -1)]);
    // Nothing is made of it where somebody may no longer change anything.
    const before = s.store.get();
    const refused = amid(moveCaption(s, first, was[0], VOICE), () => void (s.role = 'viewer'));
    expect(refused.done).toBe(false);
    expect(s.store.get()).toBe(before);
  });

  it('by moving one gives the words of all that move another time, and leaves those of the others', () => {
    const { s, ids, first, right } = late();
    const words = (id: ID) => s.store.get().clips[id].text!.words!;
    // As if one had been longer there: its words are said later than it now lasts.
    const slow = words(first).map(([at, word]): [number, string] => [at * 40, word]);
    const { text } = s.store.get().clips[first];
    s.store.commit([{ op: 'updateClip', id: first, patch: { text: { ...text!, words: slow } } }]);
    const before = words(ids[0]);
    atOnce(moveCaption(s, first, right[ids.indexOf(first)], VOICE));
    expect(words(ids[0])).toEqual(before);
    for (const id of ids) expect(words(id).at(-1)![0]).toBeLessThan(s.store.get().clips[id].duration);
    expect(words(first).map(([, word]) => word)).toEqual(slow.map(([, word]) => word));
  });

  it('leaves the others where they are if their times came with them, out of a file', () => {
    for (const how of ['moved', 'tapped']) {
      const { s, ids, first } = late();
      const k = ids.indexOf(first);
      s.store.commit(
        ids.map((id): Edit => {
          const { text } = s.store.get().clips[id];
          return { op: 'updateClip', id, patch: { text: { ...text!, words: null } } };
        }),
      );
      const before = starts(s, ids);
      if (how === 'moved')
        expect(atOnce(moveCaption(s, first, before[k] - 30, VOICE)).said).toBe('Moved the caption.');
      else {
        const { trackId } = s.store.get().clips[first];
        const along = tapAlong(s, { track: trackId, ...VOICE, frame: before[k] });
        along.tap(before[k] - 24);
        expect(atOnce(along.finish()).said).toBe('Put 1 caption where you tapped.');
      }
      expect(
        starts(s, ids).filter((at, i) => at !== before[i]),
        how,
      ).toHaveLength(1);
      expect(starts(s, ids)[k], how).toBeLessThan(before[k]);
    }
  });

  it('leaves what is certain, and what is before and behind that', () => {
    const { s, ids, first, right } = late();
    const k = ids.indexOf(first);
    const wrong = starts(s, ids);
    const got = atOnce(moveCaption(s, first, right[k], { ...VOICE, certain: () => [ids[0], ids[k + 2]] }));
    expect(got.done).toBe(true);
    expect(starts(s, ids.slice(k + 2))).toEqual(wrong.slice(k + 2));
    expect(starts(s, ids.slice(0, k))).toEqual(right.slice(0, k));
    const p = s.store.get();
    ids
      .slice(1)
      .forEach((id, i) => expect(p.clips[id].start).toBeGreaterThanOrEqual(clipEnd(p.clips[ids[i]])));
  });

  it('is refused on a locked track, for a caption that is gone and for a viewer', () => {
    const { s, first, right } = late();
    const { trackId } = s.store.get().clips[first];
    s.store.commit([{ op: 'updateTrack', id: trackId, patch: { locked: true } }]);
    const before = s.store.get();
    const locked = `${CAPTION_TRACK} is locked. Unlock it to move its captions.`;
    expect(atOnce(moveCaption(s, first, right[0], VOICE)).said).toBe(locked);
    const along = tapAlong(s, { track: trackId, ...VOICE });
    along.tap(100);
    expect(atOnce(along.finish()).said).toBe(locked);
    expect(atOnce(moveCaption(s, 'gone', 100, VOICE)).said).toBe('This caption is no longer there.');
    expect(atOnce(moveCaption(s, 'said', 100, VOICE)).said).toBe('This caption is no longer there.');
    s.role = 'viewer';
    expect(atOnce(moveCaption(s, first, right[0], VOICE)).done).toBe(false);
    expect(s.store.get()).toBe(before);
  });

  it('by tapping along puts each where the key was pressed, and changes nothing before the end', () => {
    const { s, ids, right } = late();
    const { trackId } = s.store.get().clips[ids[0]];
    const before = s.store.get();
    const along = tapAlong(s, { track: trackId, ...VOICE });
    const all = clipsOnTrack(before, trackId).map((c) => c.id);
    expect(atOnce(along.finish()).said).toBe('No caption was tapped, so nothing has changed.');
    // A press comes a fifth of a second after the word it is for.
    ids.slice(0, 5).forEach((id, i) => {
      expect(along.next()?.id).toBe(id);
      along.tap(right[i] + 6);
      if (i !== 2) return;
      // Pressed once too often.
      along.tap(right[i] + 9);
      expect(along.next()?.id).toBe(ids[4]);
      along.back();
    });
    expect(along.next()?.id).toBe(ids[5]);
    expect(s.store.get()).toBe(before);
    const got = atOnce(along.finish());
    expect(got.said).toBe('Put 5 captions where you tapped and lined up 3 others anew.');
    expect(clipsOnTrack(s.store.get(), trackId).map((c) => c.id)).toEqual(all);
    // Those that were tapped, and those behind them that were not.
    near(s, ids, right, 8);
    s.store.undo();
    expect(s.store.get().clips).toEqual(before.clips);
  });

  it('by tapping along takes off how late a hand is, which is more in a film played quickly', () => {
    // Where nobody is heard, there are no words that the press could belong to.
    const s = seat([]);
    const { clips } = atOnce(captionsFromText(s, { text: TEXT, ...VOICE }));
    const along = tapAlong(s, { track: s.store.get().clips[clips[0]].trackId, ...VOICE });
    along.tap(206);
    along.tap(412, 2);
    expect(atOnce(along.finish()).done).toBe(true);
    expect(starts(s, clips.slice(0, 2))).toEqual([200, 400]);
  });

  it('by tapping along begins at the playhead, and passes over what somebody else has removed', () => {
    const { s, ids } = late();
    const p = s.store.get();
    const { trackId } = p.clips[ids[0]];
    const along = tapAlong(s, { track: trackId, ...VOICE, frame: p.clips[ids[2]].start + 1 });
    expect(along.next()?.id).toBe(ids[2]);
    s.store.commit([{ op: 'removeClip', id: ids[2] }]);
    expect(along.next()?.id).toBe(ids[3]);
    along.tap(p.clips[ids[3]].start);
    s.store.commit([{ op: 'removeClip', id: ids[3] }]);
    expect(atOnce(along.finish())).toMatchObject({ done: false });
  });

  it('by tapping along goes on behind the one tapped last when somebody removes that', () => {
    const { s, ids } = late();
    const p = s.store.get();
    const along = tapAlong(s, { track: p.clips[ids[0]].trackId, ...VOICE });
    along.tap(p.clips[ids[0]].start);
    along.tap(p.clips[ids[1]].start);
    s.store.commit([{ op: 'removeClip', id: ids[1] }]);
    expect(along.next()?.id).toBe(ids[2]);
  });

  it('by tapping along puts those behind a long pause where they were tapped as well', () => {
    const { s, ids } = late();
    const p = s.store.get();
    const { trackId } = p.clips[ids[0]];
    // Music plays for twenty seconds after the fourth.
    s.store.commit(
      ids.slice(4).map((id) => ({ op: 'updateClip', id, patch: { start: p.clips[id].start + 600 } })),
    );
    s.speech.said = () => [];
    const along = tapAlong(s, { track: trackId, ...VOICE });
    const at = ids.map((id) => s.store.get().clips[id].start + 40);
    for (const frame of at) along.tap(frame + 6);
    const got = atOnce(along.finish());
    expect(got.said).toBe('Put 8 captions where you tapped.');
    expect(starts(s, ids)).toEqual(at);
  });

  it('never lie over one another, however far one is moved', () => {
    for (const [k, by] of [
      [4, -1000],
      [3, 1000],
      [7, -1100],
      [0, 900],
    ]) {
      const { s, ids } = late();
      const p = s.store.get();
      const { trackId } = p.clips[ids[0]];
      s.store.commit(
        ids.slice(4).map((id) => ({ op: 'updateClip', id, patch: { start: p.clips[id].start + 600 } })),
      );
      const to = Math.max(0, s.store.get().clips[ids[k]].start + by);
      expect(atOnce(moveCaption(s, ids[k], to, VOICE)).done).toBe(true);
      expect(s.store.get().clips[ids[k]].start).toBe(to);
      const all = clipsOnTrack(s.store.get(), trackId);
      expect(all.map((c) => c.id)).toEqual(ids);
      all.forEach((c, i) => i && expect(c.start, `${k} ${i}`).toBeGreaterThanOrEqual(clipEnd(all[i - 1])));
    }
  });
});
