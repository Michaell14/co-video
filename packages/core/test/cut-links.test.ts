/** Who stays linked with whom when a cut goes through a picture or a sound and misses the other. */
import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  clearTracks,
  clipEnd,
  freezeFrame,
  insertClips,
  linkedIds,
  makeClip,
  openGap,
  pasteClips,
  splitClips,
} from '../src';
import type { Clip, Edit, Project } from '../src';
import { fixture, overlaps } from './helpers';

type Stretch = [number, number];

/** Two people one after the other, the second with a cut in the picture and one in the sound. */
function cutApart(picture: Stretch, sound: Stretch) {
  const f = fixture();
  const at = (type: 'video' | 'audio', [from, to]: Stretch, linkId: string): Clip =>
    makeClip(type, type === 'video' ? f.v1.id : f.a1.id, {
      assetId: 'asset1',
      start: from,
      duration: to - from,
      sourceIn: from / 30,
      linkId,
    });
  const second = { picture: at('video', picture, 'ben'), sound: at('audio', sound, 'ben') };
  const clips = [
    at('video', [0, picture[0]], 'anna'),
    at('audio', [0, sound[0]], 'anna'),
    second.picture,
    second.sound,
  ];
  const p = applyEdits(
    f.p,
    clips.map((clip) => ({ op: 'addClip', clip }) as Edit),
  );
  return { ...f, p, ...second };
}

/** The picture is there first, its sound follows. */
const lCut = () => cutApart([90, 270], [150, 270]);
/** The sound is there first, its picture follows. */
const jCut = () => cutApart([90, 270], [60, 270]);

/** Every group of linked clips as the stretches it covers, and every clip that is linked to nothing. */
function groups(p: Project): string[] {
  const name = (c: Clip): string => `${c.type === 'audio' ? 'sound' : 'picture'} ${c.start}-${clipEnd(c)}`;
  const seen = new Set<string>();
  const out: string[] = [];
  const clips = Object.values(p.clips).sort((a, b) => a.start - b.start || (a.type === 'video' ? -1 : 1));
  for (const c of clips) {
    if (seen.has(c.id)) continue;
    const all = linkedIds(p, c.id);
    for (const id of all) seen.add(id);
    // A link that leads nowhere would show the sign for one, so it is not to be there at all.
    if (all.length === 1) expect(c.linkId, name(c)).toBeNull();
    out.push(
      all
        .map((id) => p.clips[id])
        .sort((a, b) => Number(a.type === 'audio') - Number(b.type === 'audio') || a.start - b.start)
        .map(name)
        .join(' + '),
    );
  }
  return out;
}

const annas = (picture: number, sound: number): string => `picture 0-${picture} + sound 0-${sound}`;

describe('a cut through a picture that starts before its sound', () => {
  it('leaves the sound with the piece it lies under when the clip is split', () => {
    const { p, picture } = lCut();
    const q = applyEdits(p, splitClips(p, [picture.id], 120).edits);
    expect(groups(q)).toEqual([annas(90, 150), 'picture 90-120', 'picture 120-270 + sound 150-270']);
  });

  it('moves both on together when room is made there', () => {
    const { p, v1, v2, a1 } = lCut();
    const q = applyEdits(p, openGap(p, [v1.id, v2.id, a1.id], 120, 30, [v1.id, a1.id]));
    // Anna's sound was cut as well, and its second half is under no picture of hers.
    expect(groups(q)).toEqual([
      annas(90, 120),
      'picture 90-120',
      'picture 150-300 + sound 180-300',
      'sound 150-180',
    ]);
  });

  it('does the same for clips pasted into the gap', () => {
    const { p, v1, v2, a1, picture, sound } = lCut();
    const open = applyEdits(p, openGap(p, [v1.id, v2.id, a1.id], 120, 180, [v1.id, a1.id]));
    const r = pasteClips(open, [picture, sound], 120);
    const q = applyEdits(open, r.edits);
    expect(overlaps(q)).toEqual([]);
    expect(groups(q)).toContain('picture 300-450 + sound 330-450');
    expect(groups(q)).toContain('picture 120-300 + sound 180-300');
    expect(groups(q)).toContain('picture 90-120');
  });

  it('holds a frame without parting them', () => {
    const { p, picture } = lCut();
    const r = freezeFrame(p, picture.id, 120, 60);
    const q = applyEdits(p, r.edits);
    expect(q.clips[r.created[0]].linkId).toBeNull();
    expect(groups(q)).toContain('picture 180-330 + sound 210-330');
    expect(groups(q)).toContain('picture 90-120');
  });

  it('counts for a clip dropped into the picture too', () => {
    const { p, v1 } = lCut();
    const title = makeClip('solid', v1.id, { start: 110, duration: 20 });
    const q = applyEdits(p, insertClips(p, [title]).edits);
    expect(groups(q)).toEqual([
      annas(90, 150),
      'picture 90-110',
      'picture 110-130',
      'picture 130-270 + sound 150-270',
    ]);
  });
});

describe('a cut through a sound that starts before its picture', () => {
  it('leaves the picture with the piece it lies over when the clip is split', () => {
    const { p, sound } = jCut();
    const q = applyEdits(p, splitClips(p, [sound.id], 75).edits);
    expect(groups(q)).toEqual([annas(90, 60), 'sound 60-75', 'picture 90-270 + sound 75-270']);
  });

  it('moves both on together when room is made there', () => {
    const { p, v1, v2, a1 } = jCut();
    const q = applyEdits(p, openGap(p, [v1.id, v2.id, a1.id], 75, 30, [v1.id, a1.id]));
    expect(groups(q)).toEqual([
      annas(75, 60),
      'sound 60-75',
      'picture 105-120',
      'picture 120-300 + sound 105-300',
    ]);
  });

  it('does the same for clips pasted into the gap', () => {
    const { p, v1, v2, a1, picture, sound } = jCut();
    const open = applyEdits(p, openGap(p, [v1.id, v2.id, a1.id], 75, 210, [v1.id, a1.id]));
    const q = applyEdits(open, pasteClips(open, [picture, sound], 75).edits);
    expect(overlaps(q)).toEqual([]);
    expect(groups(q)).toContain('picture 300-480 + sound 285-480');
    expect(groups(q)).toContain('picture 105-285 + sound 75-285');
    expect(groups(q)).toContain('sound 60-75');
  });

  it('holds a frame without parting them', () => {
    const { p, v1 } = jCut();
    const anna = Object.values(p.clips).find((c) => c.trackId === v1.id && c.start === 0)!;
    const q = applyEdits(p, freezeFrame(p, anna.id, 75, 60).edits);
    expect(groups(q)).toContain('picture 150-330 + sound 135-330');
    expect(groups(q)).toContain('sound 60-75');
  });
});

describe('the links of the pieces', () => {
  it('leave a partner that covers both halves with the longer one', () => {
    const { p, picture } = cutApart([90, 270], [90, 270]);
    const split = (frame: number) => groups(applyEdits(p, splitClips(p, [picture.id], frame).edits));
    expect(split(120)).toEqual([annas(90, 90), 'picture 90-120', 'picture 120-270 + sound 90-270']);
    expect(split(240)).toEqual([annas(90, 90), 'picture 90-240 + sound 90-270', 'picture 240-270']);
    // The same length on both sides: the clip that was there keeps its partner.
    expect(split(180)).toEqual([annas(90, 90), 'picture 90-180 + sound 90-270', 'picture 180-270']);
  });

  it('let go of a partner that shares no frame any more with what is left of the other', () => {
    // The picture covers 90–270 and its sound 90–130. What is laid over 90–140 leaves the picture
    // of 140–270 and, on its own track, all of a sound that belongs to none of it.
    const { p, v1 } = cutApart([90, 270], [90, 130]);
    const after = applyEdits(p, clearTracks(p, new Map([[v1.id, [[90, 140]]]])));
    expect(groups(after)).toEqual([annas(90, 90), 'sound 90-130', 'picture 140-270']);
  });

  it('give every part of a group its own side', () => {
    const f = fixture();
    const clip = (type: 'video' | 'audio' | 'text', trackId: string, start: number, duration: number) =>
      makeClip(type, trackId, { start, duration, linkId: 'all' });
    const picture = clip('video', f.v1.id, 0, 200);
    const early = clip('audio', f.a1.id, 0, 90);
    const late = clip('audio', f.a1.id, 110, 90);
    const p = applyEdits(
      f.p,
      [picture, early, late].map((c) => ({ op: 'addClip', clip: c }) as Edit),
    );
    const q = applyEdits(p, splitClips(p, [picture.id], 100).edits);
    expect(groups(q)).toEqual(['picture 0-100 + sound 0-90', 'picture 100-200 + sound 110-200']);
  });

  it('are not touched by a cut that misses the group', () => {
    const { p, picture, sound } = lCut();
    expect(splitClips(p, [picture.id, sound.id], 90).edits).toEqual([]);
    const q = applyEdits(p, splitClips(p, [picture.id, sound.id], 200).edits);
    expect(groups(q)).toEqual([
      annas(90, 150),
      'picture 90-200 + sound 150-200',
      'picture 200-270 + sound 200-270',
    ]);
    expect(q.clips[picture.id].linkId).toBe('ben');
  });
});
