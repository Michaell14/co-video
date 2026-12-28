import { VolumeOff } from 'lucide-react';
import { useCallback, useLayoutEffect, useRef } from 'react';
import {
  MAIN,
  missesSound,
  sequenceOf,
  trackLabel,
  tracksOf,
  viewOf,
  type Project,
  type Track,
} from '@tandem/core';
import { useProject, useSession, useSessionMeta } from '../../session/hooks';
import { accessBadge } from '../../state/access';
import { ducks } from '../../state/ducking';
import { beginGesture, commit } from '../../state/props';
import { useUI, type MixerDrawer, type SeqLevel } from '../../state/ui';
import { ButtonRow, cx, Slider, tip, whenCut } from '../../ui/core';
import { usingKeyboard } from '../../ui/layers';
import { said } from '../../ui/said';
import { heardInside } from '../timeline/compoundLook';
import { trackSays } from '../timeline/describe';
import type { Levels } from '../timeline/levels';
import { Meter } from './LevelMeter';
import { MasterDrawer } from './MasterDrawer';
import { LimiterNote, MasterStrip } from './MasterStrip';
import { panMark, panPlace } from './pan';
import { TrackDrawer } from './TrackDrawer';
import { TrackVolume } from './TrackVolume';
import './mixer.css';

/**
 * What becomes outside of the sound of the open compound clip, where nothing does: `silent`, the
 * clip it was opened through has no sound with it, so that nothing in here is heard there, and
 * `missed`, there is something that would be. Both false when it was opened through no clip.
 */
function outside(p: Project, path: readonly SeqLevel[]): { silent: boolean; missed: boolean } {
  const open = path[path.length - 1];
  const outer = path.length > 1 ? path[path.length - 2].seq : MAIN;
  const view = viewOf(p, outer);
  const clip = open?.via ? view.clips[open.via] : undefined;
  if (!clip || clip.seqId !== p.seq) return { silent: false, missed: false };
  return {
    silent: missesSound(view, clip, () => true),
    missed: missesSound(view, clip, heardInside),
  };
}

export function Mixer() {
  const readOnly = !useSession().canEdit;
  // Access can change while the panel is open.
  const meta = useSessionMeta();
  const project = useProject((p) => p);
  const { audio } = tracksOf(project);
  // The strips are those of the timeline that is open, and what it plays is the mix.
  const inside = project.seq === MAIN ? null : (sequenceOf(project, project.seq)?.name ?? null);
  const path = useUI((s) => s.seqPath);
  const { silent, missed } = outside(project, path);
  const drawer = useUI((s) => s.mixerDrawer);
  const fxTrack = drawer?.kind === 'track' ? audio.find((t) => t.id === drawer.id) : undefined;
  const strips = useRef<HTMLDivElement>(null);
  const show = (next: MixerDrawer | null) => useUI.getState().set({ mixerDrawer: next });
  // Between the button of a strip and its drawer stand all the strips after it. Whoever opens one by
  // key is taken into it, and has not to walk past them.
  const enter = useRef(false);
  const open = (next: MixerDrawer | null) => {
    enter.current = !!next && usingKeyboard();
    show(next);
  };
  useLayoutEffect(() => {
    if (!enter.current) return;
    enter.current = false;
    strips.current?.parentElement?.querySelector<HTMLElement>('.mixer__fx')?.focus({ preventScroll: true });
  }, [drawer]);
  // The keyboard goes back to the button that opened the drawer, and not off the page with it.
  const close = () => {
    const opens = drawer?.kind === 'track' ? drawer.id : 'master';
    show(null);
    strips.current?.querySelector<HTMLElement>(`[data-opens="${opens}"]`)?.focus();
  };
  return (
    <>
      {/* The tab says that this is the mixer. A head is there for what else has to be known. */}
      {(inside !== null || readOnly) && (
        <div className="panel__head">
          <div className="panel__title mixer__title" title={inside ?? undefined}>
            {inside !== null && said(`Inside “${inside}”`)}
          </div>
          <span className="panel__spacer" />
          {readOnly && <span className="badge">{accessBadge(meta)}</span>}
        </div>
      )}
      {missed && (
        <p className="mixer__note">
          <VolumeOff />
          <span>
            The clip you opened does not play this sound. Go back, right-click it and choose “Compound clip”,
            then “Add its sound”.
          </span>
        </p>
      )}
      <div className="panel__body mixer">
        <LimiterNote readOnly={readOnly} />
        <div className="mixer__strips" ref={strips}>
          {audio.map((t) => (
            <Strip
              key={t.id}
              track={t}
              label={trackLabel(project, t)}
              fxOpen={t.id === fxTrack?.id}
              onFx={() => open(t.id === fxTrack?.id ? null : { kind: 'track', id: t.id })}
              readOnly={readOnly}
            />
          ))}
          {inside !== null && !audio.length && (
            <div className="empty mixer__empty">
              <VolumeOff />
              <b>No sound in here</b>
              This compound clip has no sound tracks. Add a sound to it and its track is mixed here.
              {silent &&
                ' To hear it outside too, go back afterwards, right-click the clip and choose “Compound clip”, then “Add its sound”.'}
            </div>
          )}
          <MasterStrip
            open={drawer?.kind === 'master'}
            onOpen={() => open(drawer?.kind === 'master' ? null : { kind: 'master' })}
            readOnly={readOnly}
          />
        </div>
        {fxTrack && drawer?.kind === 'track' && (
          <TrackDrawer
            key={fxTrack.id}
            project={project}
            track={fxTrack}
            opened={drawer}
            label={trackLabel(project, fxTrack)}
            onClose={close}
            readOnly={readOnly}
          />
        )}
        {drawer?.kind === 'master' && <MasterDrawer onClose={close} readOnly={readOnly} />}
      </div>
    </>
  );
}

function Strip({
  track: t,
  label,
  fxOpen,
  onFx,
  readOnly,
}: {
  track: Track;
  label: string;
  fxOpen: boolean;
  onFx: () => void;
  readOnly: boolean;
}) {
  // What the strip's controls are called: two tracks can have the same name, and never the same place.
  const name = trackSays(label, t.name);
  const update = (patch: Partial<Track>, merge = false) =>
    commit([{ op: 'updateTrack', id: t.id, patch }], merge);
  // The button of the drawer is lit while something in it is at work, and says what that is.
  const works = [t.eq?.enabled && 'EQ', t.compressor?.enabled && 'compressor', ducks(t) && 'ducking'].filter(
    (name) => !!name,
  );
  const atWork = works.length ? `On: ${works.join(', ')}` : 'All off';
  const level = useCallback((levels: Levels) => [levels.tracks[t.id] ?? 0], [t.id]);
  return (
    <div
      className="strip"
      role="group"
      aria-label={`Track ${name}`}
      data-muted={t.muted}
      data-readonly={readOnly || undefined}
    >
      <div className="strip__name">
        <span className="th__tag mono">{label}</span>
        <span className="strip__of" dir="auto" {...whenCut(t.name)}>
          {t.name}
        </span>
      </div>
      <div className="strip__pan" inert={readOnly}>
        <Slider
          value={t.pan}
          min={-1}
          max={1}
          origin={0}
          defaultValue={0}
          onStart={beginGesture}
          onChange={(pan) => update({ pan: Math.round(pan * 100) / 100 }, true)}
          ariaLabel={`Pan, ${name}`}
          valueText={panPlace}
        />
        <span className="mono" aria-hidden>
          {panMark(t.pan)}
        </span>
      </div>
      <TrackVolume track={t} name={name} meter={<Meter channels={1} pick={level} />} readOnly={readOnly} />
      <ButtonRow className="strip__btns" label={`Mute, solo and effects, ${name}`}>
        {/* The letters are what a mixer shows. Read out, each button says what it does, and to which track. */}
        <button
          className={cx('strip__btn hit', t.muted && 'strip__btn--mute')}
          aria-label={`Mute, ${name}`}
          aria-pressed={t.muted}
          inert={readOnly}
          onClick={() => update({ muted: !t.muted })}
          {...tip('Mute')}
        >
          M
        </button>
        <button
          className={cx('strip__btn hit', t.solo && 'strip__btn--solo')}
          aria-label={`Solo, ${name}`}
          aria-pressed={t.solo}
          inert={readOnly}
          onClick={() => update({ solo: !t.solo })}
          {...tip('Solo')}
        >
          S
        </button>
        <button
          className={cx('strip__btn hit', works.length > 0 && 'strip__btn--fx', fxOpen && 'strip__btn--open')}
          data-opens={t.id}
          aria-label={`EQ, compressor and ducking, ${name}`}
          aria-description={atWork}
          aria-expanded={fxOpen}
          onClick={onFx}
          {...tip('EQ, compressor & ducking')}
        >
          FX
        </button>
      </ButtonRow>
    </div>
  );
}
