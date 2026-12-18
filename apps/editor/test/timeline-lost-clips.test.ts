import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  MAIN,
  applyEdits,
  makeClip,
  ProjectStore,
  removeTrack,
  tracksOf,
  trackLabel,
  addTrack,
  viewOf,
} from '@tandem/core';
import { discardEdits, restoreEdits } from '../src/features/timeline/lostClipEdits';

/** Two people in one project who exchange what they did only when `sync` is called. */
function pair() {
  const a = new ProjectStore();
  a.initIfEmpty();
  const b = new ProjectStore();
  const sync = () => {
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), 'remote');
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc), 'remote');
  };
  sync();
  return { a, b, sync };
}

/**
 * A adds a picture and a sound track and removes them again while B, who has not heard of the
 * removal yet, puts clips on them: two on the picture track, one on the sound track.
 */
function lost() {
  const { a, b, sync } = pair();
  const video = addTrack(a.get(), 'video');
  a.commit(video.edits);
  const audio = addTrack(a.get(), 'audio');
  a.commit(audio.edits);
  sync();
  a.commit([...removeTrack(a.get(), video.trackId), ...removeTrack(a.get(), audio.trackId)]);
  const clips = [
    makeClip('video', video.trackId, { start: 100, duration: 50 }),
    makeClip('video', video.trackId, { start: 150, duration: 30 }),
    makeClip('audio', audio.trackId, { start: 100, duration: 80 }),
  ];
  b.commit(clips.map((clip) => ({ op: 'addClip', clip })));
  sync();
  return { a, b, sync, clips };
}

const where = (s: ProjectStore): string[] =>
  Object.values(s.get().clips)
    .map((c) => `${trackLabel(s.get(), s.get().tracks[c.trackId])}:${c.start}+${c.duration}`)
    .sort();

describe('clips whose track was removed as they were placed', () => {
  it('are in the document and on no track, for both people', () => {
    const { a, b, clips } = lost();
    for (const s of [a, b]) {
      expect(Object.keys(s.get().clips)).toEqual([]);
      expect(
        s
          .hiddenClips()
          .map((c) => c.id)
          .sort(),
      ).toEqual(clips.map((c) => c.id).sort());
    }
  });

  it('come back on a new track of their kind, together where they were together, as one undo step', () => {
    const { a, b, sync } = lost();
    const before = { video: tracksOf(b.get()).video.length, audio: tracksOf(b.get()).audio.length };
    b.commit(restoreEdits(b.get(), b.hiddenClips()));
    sync();
    for (const s of [a, b]) {
      expect(s.hiddenClips()).toEqual([]);
      expect(tracksOf(s.get()).video).toHaveLength(before.video + 1);
      expect(tracksOf(s.get()).audio).toHaveLength(before.audio + 1);
      const top = `V${before.video + 1}`;
      const last = `A${before.audio + 1}`;
      expect(where(s)).toEqual([`${last}:100+80`, `${top}:100+50`, `${top}:150+30`]);
    }
    b.undo();
    sync();
    for (const s of [a, b]) {
      expect(Object.keys(s.get().clips)).toEqual([]);
      expect(s.hiddenClips()).toHaveLength(3);
      expect(tracksOf(s.get()).video).toHaveLength(before.video);
    }
  });

  it('come back on tracks of the timeline that is being looked at', () => {
    const { b } = lost();
    // The project with a compound clip in it, seen from the main timeline and from inside.
    const main = applyEdits(b.get(), [
      { op: 'addSequence', sequence: { id: 'inside', name: 'Compound 1', createdAt: 0 } },
    ]);
    for (const p of [main, viewOf(main, 'inside')]) {
      const edits = restoreEdits(p, b.hiddenClips());
      const made = edits.flatMap((e) => (e.op === 'addTrack' ? [e.track] : []));
      expect(made.map((t) => t.kind)).toEqual(['video', 'audio']);
      for (const track of made) expect(track.seq).toBe(p.seq);
      // The clips are on them, in that timeline and in no other.
      const out = applyEdits(p, [
        ...b.hiddenClips().map((clip) => ({ op: 'addClip' as const, clip })),
        ...edits,
      ]);
      expect(Object.keys(out.clips)).toHaveLength(3);
      for (const clip of Object.values(out.clips)) expect(out.tracks[clip.trackId].seq).toBe(p.seq);
      const other = viewOf(out, p.seq === MAIN ? 'inside' : MAIN);
      expect(Object.keys(other.clips)).toEqual([]);
    }
  });

  it('are gone for good when discarded', () => {
    const { a, b, sync } = lost();
    a.commit(discardEdits(a.hiddenClips()));
    sync();
    for (const s of [a, b]) {
      expect(s.hiddenClips()).toEqual([]);
      expect(Object.keys(s.get().clips)).toEqual([]);
    }
  });
});
