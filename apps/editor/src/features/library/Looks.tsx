/** The looks in the library: finished styles on tiles that show the person's own picture. */
import { Check } from 'lucide-react';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  LOOK_AMOUNT_PATH,
  LOOK_GROUPS,
  lookOf,
  LOOKS,
  pictureFrame,
  type ID,
  type LookDef,
  type Project,
} from '@tandem/core';
import { usePlayer, useSession } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { clipsAtFrame } from '../../state/edits';
import { lookTargets, sharedLook } from '../../state/looks';
import { useUI } from '../../state/ui';
import { tip } from '../../ui/core';
import { NumericRow } from '../inspector/controls';
import { useLiveClips, usePlayheadTick } from '../inspector/live';
import { asLook, noMatch } from '../search/things';
import { FoundStatus, KindChips, LeadsOn, Results, SearchBar, useBrowser } from './Browser';
import { useDrawnTile } from './drawQueue';
import { drawLook, TILE, useLookPicture } from './lookTiles';
import { tile, TileGrid } from './TileGrid';
import { useTryingOn } from './trying';

/** What a press on a tile is about at this moment. */
interface Concerned {
  /** The clips a look goes on. */
  clips: ID[];
  /** The look they have in common, null for none of them having one, undefined when they differ. */
  look: string | null | undefined;
  /** Each of them has one, so its strength can be set. */
  dressed: boolean;
  /** One of them is in the frame under the playhead. */
  seen: boolean;
  /** The clips whose look is left out of the picture on the tiles; null when no clip is in the frame. */
  bare: ID[] | null;
}

function concerned(p: Project, selection: readonly ID[], frame: number): Concerned {
  const { clips } = lookTargets(p, selection, frame);
  const shared = sharedLook(p, clips);
  const inFrame = clipsAtFrame(p, pictureFrame(p, frame)).filter(
    (c) => c.type !== 'audio' && c.enabled && !p.tracks[c.trackId]?.hidden,
  );
  const seen = clips.some((id) => inFrame.some((c) => c.id === id));
  // Selected clips may be anywhere on the timeline. The tiles show what is under the playhead, and
  // it is that picture which has to be without its look then.
  const bare = seen ? clips : lookTargets(p, [], frame).clips;
  return {
    clips,
    look: !shared ? undefined : shared.on ? shared.look : shared.look === null ? null : undefined,
    dressed: clips.length > 0 && clips.every((id) => lookOf(p.clips[id])),
    seen,
    bare: inFrame.length ? bare : null,
  };
}

/** The same, kept up as the project, the selection and the playhead change. */
function useConcerned(): Concerned {
  const session = useSession();
  const player = usePlayer();
  const selection = useUI((s) => s.selection);
  // As text it is the same for as long as nothing of it changes, however often it is looked at.
  const text = useSyncExternalStore(
    (notify) => {
      const offs = [session.store.subscribe(notify), player?.onFrame(notify)];
      return () => offs.forEach((off) => off?.());
    },
    () => JSON.stringify(concerned(session.store.get(), selection, Math.floor(player?.getFrame() ?? 0))),
  );
  const last = useRef<{ text: string; now: Concerned } | null>(null);
  if (last.current?.text !== text) last.current = { text, now: JSON.parse(text) as Concerned };
  return last.current.now;
}

function LookTile({
  look,
  name,
  about,
  picture,
  on,
  tried,
  apply,
}: {
  look: string | null;
  name: string;
  about: string;
  picture: ImageData | null;
  on: boolean;
  tried: ReturnType<ReturnType<typeof useTryingOn>['tried']>;
  apply: () => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useDrawnTile(
    ref,
    () => {
      const context = ref.current?.getContext('2d');
      // It is empty until the first picture is there, which takes a moment.
      if (!picture || !context) return 'drawn';
      return drawLook(picture, look, context);
    },
    picture,
  );
  const { onPointerEnter, onPointerLeave, ...tooltip } = tip(about);
  return (
    <button
      className="fx"
      aria-pressed={on}
      aria-description={about}
      {...tooltip}
      {...tried}
      onPointerEnter={(e) => {
        onPointerEnter(e);
        tried.onPointerEnter(e);
      }}
      onPointerLeave={() => {
        onPointerLeave();
        tried.onPointerLeave();
      }}
      {...tile({ kind: 'look', look }, name, apply)}
    >
      <span className="fx__picture">
        <canvas ref={ref} width={TILE.width} height={TILE.height} className="fx__thumb" />
        {on && <Check className="fx__tick" />}
      </span>
      <span>{name}</span>
    </button>
  );
}

/** Longer than the two presses of a double-click are apart, in milliseconds. */
const AFTER_PRESS = 500;

/** How strong the look is, beside the tiles, so that nobody has to cross the screen for it. */
function Strength({ clips: ids }: { clips: ID[] }) {
  const clips = useLiveClips(ids);
  usePlayheadTick(clips.some((c) => c.keyframes[LOOK_AMOUNT_PATH]?.length > 0));
  const readOnly = !useSession().canEdit;
  // The row takes its room from the tiles. The one that was just pressed may have been the last that
  // was seen: it comes back into view, once a second press of a double-click cannot meet another.
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => {
      const pressed = row.current?.closest('.pool')?.querySelector('.fx[aria-pressed="true"]');
      if (!pressed?.matches(':hover, :focus')) return;
      const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
      pressed.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
    }, AFTER_PRESS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="lib__strength" ref={row} inert={readOnly}>
      <NumericRow
        clips={clips}
        path={LOOK_AMOUNT_PATH}
        label="Strength"
        min={0}
        max={1}
        scale={100}
        precision={0}
        suffix="%"
        defaultValue={1}
        slider
        animatable={false}
      />
    </div>
  );
}

const groupOf = (l: LookDef): string => l.group;

export function LooksBrowser() {
  const { query, kind, setKind, list, narrowed } = useBrowser(LOOKS, asLook, groupOf);
  const now = useConcerned();
  const picture = useLookPicture(now.bare);
  const { tried, end } = useTryingOn(now.clips, now.seen, now.look);
  const apply = (look: string | null) => (): void => {
    cmd.applyLook(look);
    end();
  };
  // With clips of different looks no tile is the one they have.
  const has = now.clips.length ? now.look : undefined;
  return (
    <div className="pool">
      <SearchBar things="looks" count={LOOKS.length} />
      <Results>
        <KindChips kinds={LOOK_GROUPS} value={kind} onChange={setKind} />
        <TileGrid className="fx-grid" role="group" aria-label="Looks">
          {!narrowed && (
            <LookTile
              look={null}
              name="Original"
              about="Shows the clip as it is without one."
              picture={picture}
              on={has === null}
              tried={tried(null)}
              apply={apply(null)}
            />
          )}
          {list.map((l) => (
            <LookTile
              key={l.id}
              look={l.id}
              name={l.name}
              about={l.description}
              picture={picture}
              on={has === l.id}
              tried={tried(l.id)}
              apply={apply(l.id)}
            />
          ))}
          {list.length === 0 && <div className="lib__none">{noMatch('looks', query)}</div>}
        </TileGrid>
      </Results>
      <LeadsOn tab="looks" />
      {now.dressed && <Strength clips={now.clips} />}
      <FoundStatus said={narrowed ? `${list.length} ${list.length === 1 ? 'look' : 'looks'}` : null} />
    </div>
  );
}
