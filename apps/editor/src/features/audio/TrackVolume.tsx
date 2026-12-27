/**
 * The volume of a track in its strip. With volume points it is another one at every moment: the fader
 * and the number show the one at the playhead, and what is set there is set at the playhead.
 */
import { Diamond } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { fpsOf, type Track } from '@tandem/core';
import { usePlayer, useProject, useSession } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { beginGesture, commit } from '../../state/props';
import { pointAt, pointBeside, volumeAt, volumeSetAt } from '../../state/trackPoints';
import { useUI } from '../../state/ui';
import { NO_POINT_AFTER, NO_POINT_BEFORE, NO_POINTS } from '../../state/why';
import { NumberField, openContextMenu, tip, type MenuEntry } from '../../ui/core';
import { DB_MAX, DB_MIN, Fader, placeFader } from './Fader';

/**
 * What the fader and the number of a track work with. `now` is the volume at the playhead, and
 * `strip` goes on the element they stand in: while it plays, and with every step of the playhead, they
 * are moved there and not drawn again.
 *
 * What is written goes to the frame at which the hand took hold. While it plays a drag makes one point
 * and no trail of them, and the control stays under the hand instead of running on with the line.
 */
function useTrackVolume(track: Track) {
  const session = useSession();
  const player = usePlayer();
  const { id } = track;
  // A drag of the line on the timeline is a preview, and moves the fader with it.
  const shown = useUI((s) => s.preview?.tracks[id]) ?? track;
  const latest = useRef(shown);
  latest.current = shown;
  const strip = useRef<HTMLDivElement>(null);
  /** The frame a hand took hold at, while it holds, and the one it held last. */
  const held = useRef<number | null>(null);
  const last = useRef<number | null>(null);
  /** The frame at which the keyboard came to the number while it played. */
  const typing = useRef<number | null>(null);

  const at = useCallback((): number => {
    if (held.current !== null) return held.current;
    const waits = player?.getState().playing ? typing.current : null;
    return waits ?? player?.getFrame() ?? 0;
  }, [player]);
  const now = useCallback(
    (): number => volumeAt(latest.current, at(), fpsOf(session.store.get().settings)),
    [at, session],
  );
  const write = (frame: number, db: number) => {
    const p = session.store.get();
    if (!p.tracks[id]) return;
    const patch = volumeSetAt(p.tracks[id], Math.floor(frame), db, fpsOf(p.settings));
    commit([{ op: 'updateTrack', id, patch }], true);
  };

  const place = useCallback(() => {
    const el = strip.current;
    if (!el) return;
    const db = now();
    placeFader(el, db);
    const field = el.querySelector('input');
    // Someone who is typing a number is left to it.
    if (field && field !== document.activeElement) field.value = db.toFixed(1);
  }, [now]);
  // Whatever has been drawn last was right for the moment it was drawn at.
  useLayoutEffect(place);
  const moves = !!shown.volumeKeys?.length;
  useEffect(() => (moves && player ? player.onFrame(place) : undefined), [moves, player, place]);

  return {
    strip,
    now,
    change: (db: number) => write(at(), db),
    reset: () => write(last.current ?? at(), 0),
    hold: () => {
      last.current = held.current ??= Math.floor(at());
    },
    release: () => {
      held.current = null;
    },
    /** The keyboard has come to the number, or left it. */
    type: (on: boolean) => {
      typing.current = on && player?.getState().playing ? Math.floor(player.getFrame()) : null;
    },
  };
}

/** The fader of a track, with its meter beside it, and under it the number and the diamond. */
export function TrackVolume({
  track,
  name,
  meter,
  readOnly,
}: {
  track: Track;
  name: string;
  meter: React.ReactNode;
  readOnly: boolean;
}) {
  const volume = useTrackVolume(track);
  const value = volume.now();
  const session = useSession();
  const player = usePlayer();
  const pointMenu = (): MenuEntry[] => {
    const p = session.store.get();
    const t = p.tracks[track.id] ?? track;
    const fps = fpsOf(p.settings);
    const frame = Math.floor(player?.getFrame() ?? 0);
    const none = (dir: -1 | 1) => pointBeside(t, frame, dir, fps) === null;
    return [
      // The diamond, for where the strip is higher than its panel and the row with it out of view.
      { label: pointSaid(!!pointAt(t, frame, fps)), onSelect: () => cmd.toggleVolumePoint(track.id) },
      'separator',
      {
        label: 'Previous volume point',
        off: none(-1) && NO_POINT_BEFORE,
        onSelect: () => cmd.stepVolumePoint(track.id, -1),
      },
      {
        label: 'Next volume point',
        off: none(1) && NO_POINT_AFTER,
        onSelect: () => cmd.stepVolumePoint(track.id, 1),
      },
      'separator',
      {
        label: 'Remove all volume points',
        danger: true,
        off: !t.volumeKeys?.length && NO_POINTS,
        onSelect: () => cmd.clearVolumePoints(track.id),
      },
    ];
  };
  const label = `Volume, ${name}`;
  return (
    <div className="strip__volume" ref={volume.strip}>
      <div className="strip__main">
        {meter}
        <div className="strip__fader" inert={readOnly}>
          <Fader
            label={label}
            value={value}
            now={volume.now}
            onChange={volume.change}
            onHold={volume.hold}
            onRelease={volume.release}
            onReset={volume.reset}
            onContextMenu={(e) => openContextMenu(e, pointMenu())}
          />
        </div>
      </div>
      <div
        className="strip__level"
        inert={readOnly}
        onFocus={(e) => volume.type(e.target instanceof HTMLInputElement)}
        onBlur={() => volume.type(false)}
      >
        <NumberField
          value={value}
          now={volume.now}
          onChange={volume.change}
          onStart={() => {
            volume.hold();
            beginGesture();
          }}
          onEnd={volume.release}
          min={DB_MIN}
          max={DB_MAX}
          step={0.1}
          precision={1}
          defaultValue={0}
          ariaLabel={label}
        />
        <PointButton track={track} name={name} />
      </div>
    </div>
  );
}

const pointSaid = (there: boolean): string =>
  there ? 'Remove the volume point at the playhead' : 'Add a volume point at the playhead';

/** Makes a volume point where the playhead is, or takes away the one that is there. */
function PointButton({ track, name }: { track: Track; name: string }) {
  const player = usePlayer();
  const fps = useProject((p) => fpsOf(p.settings));
  const subscribe = useCallback((fn: () => void) => player?.onFrame(fn) ?? (() => {}), [player]);
  const on = useSyncExternalStore(
    subscribe,
    () => pointAt(track, Math.floor(player?.getFrame() ?? 0), fps) !== null,
  );
  const said = pointSaid(on);
  return (
    <button
      type="button"
      className="strip__point"
      data-points={!!track.volumeKeys?.length || undefined}
      data-on={on || undefined}
      aria-label={`${said}, ${name}`}
      onClick={() => cmd.toggleVolumePoint(track.id)}
      {...tip(said)}
    >
      <Diamond fill={on ? 'currentColor' : 'none'} strokeWidth={2.5} />
    </button>
  );
}
