/** What tells the tracks from each other where somebody has to choose among them. */
import { clipsOnTrack, closedOff, type Project, type Track } from '@tandem/core';

/**
 * The name somebody has given a track, else what lies on it. Hardly anybody names a track in a first film,
 * and "A2" beside a box to tick does not say whether that is the voice or the song.
 */
export function whatIsOn(p: Project, track: Track): string {
  if (track.name) return track.name;
  const names = new Set<string>();
  for (const c of clipsOnTrack(p, track.id)) {
    const name = c.name || (c.assetId ? p.assets[c.assetId]?.name : '');
    if (name) names.add(name);
  }
  const [first = '', ...more] = names;
  return more.length ? `${closedOff(first)} and ${more.length} more` : first;
}
