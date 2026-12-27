/** The looks in the library: finished styles on tiles that show the person's own picture. */
import { Check } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { LOOK_AMOUNT_PATH, LOOK_GROUPS, LOOKS, type ID, type LookDef } from '@tandem/core';
import { usePlayer, useSession } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { useUI } from '../../state/ui';
import { tip } from '../../ui/core';
import { NumericRow } from '../inspector/controls';
import { useLiveClips, usePlayheadTick } from '../inspector/live';
import { NoMatch } from '../search/NoMatch';
import { asLook } from '../search/things';
import { clearSearch, FoundStatus, KindChips, LeadsOn, Results, SearchBar, useBrowser } from './Browser';
import { concerning, type Concerned } from './concerned';
import { useDrawnTile } from './drawQueue';
import { drawLook, TILE, useLookPicture } from './lookTiles';
import { tile, TileGrid } from './TileGrid';
import { useTryingOn } from './trying';

/** What a press on a tile is about, kept up as the project, the selection and the playhead change. */
function useConcerned(): Concerned {
  const session = useSession();
  const player = usePlayer();
  const selection = useUI((s) => s.selection);
  const [concerned] = useState(concerning);
  return useSyncExternalStore(
    (notify) => {
      const offs = [session.store.subscribe(notify), player?.onFrame(notify)];
      return () => offs.forEach((off) => off?.());
    },
    () => concerned(session.store.get(), selection, Math.floor(player?.getFrame() ?? 0)),
  );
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
function Strength({ clips: ids }: { clips: readonly ID[] }) {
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
          {list.length === 0 && <NoMatch things="looks" query={query} onClear={clearSearch} />}
        </TileGrid>
      </Results>
      <LeadsOn tab="looks" />
      {now.dressed && <Strength clips={now.clips} />}
      <FoundStatus said={narrowed ? `${list.length} ${list.length === 1 ? 'look' : 'looks'}` : null} />
    </div>
  );
}
