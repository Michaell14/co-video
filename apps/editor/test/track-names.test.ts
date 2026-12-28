import { expect, it } from 'vitest';
import { applyEdits, emptyProject, makeClip, makeTrack, type Edit } from '@tandem/core';
import { whatIsOn } from '../src/state/trackNames';

it('tells a track without a name by what lies on it, from the start of the film on', () => {
  const on = (trackId: string, name: string, start: number): Edit => ({
    op: 'addClip',
    clip: makeClip('audio', trackId, { id: `${name}${start}`, name, start, duration: 10 }),
  });
  const p = applyEdits(emptyProject(), [
    ...['a', 'b', 'c', 'd'].map((id, i): Edit => ({
      op: 'addTrack',
      track: { ...makeTrack('audio', i), id, name: id === 'c' ? 'Guest' : '' },
    })),
    on('a', 'Second.wav', 50),
    on('a', 'Interview.mp4', 0),
    on('a', 'Interview.mp4', 20),
    on('b', 'Song.mp3', 0),
    on('c', 'Voice.wav', 0),
  ]);
  expect(['a', 'b', 'c', 'd'].map((id) => whatIsOn(p, p.tracks[id]))).toEqual([
    'Interview.mp4 and 1 more',
    'Song.mp3',
    'Guest',
    '',
  ]);
});
