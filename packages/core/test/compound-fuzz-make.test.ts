import { describe, expect, it } from 'vitest';
import {
  MAIN,
  NOTE_EDGE_TRANSITION,
  applyEdits,
  audibleTracks,
  clipEnd,
  findClip,
  isRefused,
  makeCompound,
  viewOf,
  withLinked,
} from '../src';
import type { Clip, ID, Project, Track } from '../src';
import {
  type Leaf,
  deepFreeze,
  faults,
  leaves,
  pick,
  randomProject,
  resetIds,
  seeded,
  some,
} from './compound-random';

/** What a track does to the sound that goes through it, with settings that are switched off left out. */
const shaping = (t: Track): string =>
  JSON.stringify({
    volume: t.volume,
    pan: t.pan,
    eq: t.eq?.enabled ? t.eq : null,
    compressor: t.compressor?.enabled ? t.compressor : null,
  });
const NONE = JSON.stringify({ volume: 0, pan: 0, eq: null, compressor: null });

/**
 * What every sound clip of the main timeline goes through on its way out, compound clips included:
 * the tracks that shape it, in order, and whether it is heard at all.
 */
function mix(p: Project, at: Project = p, through: string[] = [], heard = true): Map<ID, string> {
  const out = new Map<ID, string>();
  const audible = audibleTracks(at);
  for (const c of Object.values(at.clips)) {
    if (c.type !== 'audio') continue;
    const t = at.tracks[c.trackId];
    const chain = [...(shaping(t) === NONE ? [] : [shaping(t)]), ...through];
    const sounds = heard && audible.has(t.id) && c.enabled && !c.audioMuted;
    if (c.seqId == null) out.set(c.id, JSON.stringify({ chain, sounds, volume: c.volume, pan: c.pan }));
    else {
      expect([c.volume, c.pan, c.fadeIn, c.fadeOut]).toEqual([0, 0, 0, 0]);
      for (const [id, v] of mix(p, viewOf(p, c.seqId), chain, sounds)) out.set(id, v);
    }
  }
  return out;
}

/** How many projects are tried. They are the same on every run; `FUZZ_SEEDS` asks for more of them. */
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 400);

describe('making a compound clip of clips chosen at random', () => {
  it('changes no frame of the picture and no sound', () => {
    let made = 0;
    let refused = 0;
    let kept = 0;
    let between = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetIds();
      const rnd = seeded(seed * 104729);
      const p = deepFreeze(randomProject(rnd, { touching: 0.6, speeds: true, locks: seed % 5 === 0 }));
      const all = Object.values(p.clips);
      if (!all.length) continue;
      const ids = some(rnd, all, pick(rnd, [0.1, 0.3, 0.6])).map((c) => c.id);
      if (!ids.length) ids.push(pick(rnd, all).id);
      const label = `seed ${seed}`;
      const r = makeCompound(p, ids, { now: 5 });
      if (isRefused(r)) {
        refused++;
        // Nothing but a lock or a transition that would be cut in two stands in the way here.
        expect(r.refused, label).toMatch(
          /^Unlock .* first: |^Cannot make a compound clip: the transition between /,
        );
        continue;
      }
      made++;
      const q = applyEdits(p, r.edits);
      expect(faults(q), label).toEqual([]);
      const chosen = new Set(withLinked(p, ids));
      // Every clip is where it was and as it was, but for the track of the chosen ones, and the
      // transition that one of them hands over to the compound clip.
      const handed = r.notes.includes(NOTE_EDGE_TRANSITION);
      if (handed) kept++;
      for (const c of all) {
        const now = findClip(q, c.id)?.clip as Clip;
        const where = findClip(q, c.id)?.seq;
        if (!chosen.has(c.id)) {
          expect(now, label).toBe(c);
          expect(where).toBe(MAIN);
          continue;
        }
        expect(where, label).toBe(r.seq);
        const { trackId: _was, transIn: wasIn, ...rest } = c;
        const { trackId: _now, transIn: nowIn, ...same } = now;
        expect(same, label).toEqual(rest);
        if (nowIn !== wasIn) expect([handed, nowIn], label).toEqual([true, null]);
      }
      // The picture, frame by frame over the frames of the chosen clips and a little more.
      const S = Math.min(...[...chosen].map((id) => p.clips[id].start));
      const E = Math.max(...[...chosen].map((id) => clipEnd(p.clips[id])));
      // A clip that lay between the chosen ones is now above or below all of them, and says so.
      const moved = r.notes.some((n) => n.includes('was between the selected clips'));
      if (moved) between++;
      const key = ({ top: _, ...l }: Leaf): string => JSON.stringify(l);
      for (let f = Math.max(0, S - 12); f < E + 12; f++) {
        // A transition at the edge of the compound clip holds the edge frame from there on.
        if (handed && (Math.abs(f - S) <= 6 || Math.abs(f - E) <= 6)) continue;
        const was = leaves(p, f).map(key);
        const now = leaves(q, f).map(key);
        if (moved) expect(now.slice().sort(), `${label} frame ${f}`).toEqual(was.slice().sort());
        else expect(now, `${label} frame ${f}`).toEqual(was);
      }
      // The sound: every clip goes through the same settings on its way out, and is heard or not
      // as it was.
      expect(new Map([...mix(q)].sort()), label).toEqual(new Map([...mix(p)].sort()));
    }
    expect(made).toBeGreaterThan(SEEDS / 2);
    expect(Math.min(refused, kept, between)).toBeGreaterThan(SEEDS / 50);
  });
});
