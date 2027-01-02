import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  CaseUpper,
  CloudOff,
  CloudUpload,
  CopyCheck,
  CopyPlus,
  CornerRightDown,
  FileWarning,
  Italic,
  Link2,
  Minus,
  Palette,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  TriangleAlert,
  TrianglesCenterlineDashedHorizontal,
  TrianglesCenterlineDashedVertical,
  Ungroup,
  Unlink2,
  Volume2,
  VolumeOff,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  clipEnd,
  clipLabel,
  DEFAULT_MASK,
  DEFAULT_SHAPE,
  DEFAULT_TEXT,
  effectsOf,
  formatTimecode,
  fxPath,
  getEffectDef,
  getTransitionDef,
  isCompound,
  LOOK_ID,
  lookOf,
  maxTransitionDuration,
  transitionRepeats,
  meanSpeed,
  removeEffect,
  sequenceOf,
  sequenceSpan,
  setEffectParam,
  shapeOf,
  speedRange,
  TEXT_ANIMATIONS,
  TRANSITION_CATEGORIES,
  TRANSITIONS,
  withoutMask,
  type BlendMode,
  type Clip,
  type FitMode,
  type ID,
  type Mask,
  type Project,
  type ProjectSettings,
  type RampPoint,
  type ShapeProps,
  type TextProps,
  type Transition,
} from '@tandem/core';
import { isNeutralGrade, regrow, typed } from '@tandem/engine';
import { FONTS, fontByFamily, type FontChoice } from '../../fonts';
import {
  currentSession,
  useArriving,
  useOfflineNotice,
  useSession,
  useSessionMeta,
} from '../../session/hooks';
import { accessBadge } from '../../state/access';
import { cmd, effectiveSelection } from '../../state/commands';
import { driftOf, driftSpoken } from '../../state/inSync';
import { arrivalNotice, mediaAvailable } from '../../state/media';
import { beginGesture, commit, patchClips, setScale, withParts, type Parts } from '../../state/props';
import { onlyCompound, usesOf } from '../../state/sequences';
import { FIT_NAMES, frameOf } from '../../state/shape';
import { shortcutOf } from '../../state/shortcuts';
import { keepStretches, stretchesOf } from '../../state/stretches';
import {
  rampGroups,
  rampLead,
  retimeRefusal,
  speedEdits,
  speedGesture,
  speedGestureCutShort,
  speedRippleEdits,
  speedStepped,
  type Retime,
  type SpeedGesture,
} from '../../state/timing';
import { whyTitleWent } from '../../state/titleLost';
import { useUI } from '../../state/ui';
import {
  FIRST_ALREADY,
  LAST_ALREADY,
  POINT_FIRST,
  RAMP_SETS_THIS,
  TWO_POINTS,
  whyNoEdit,
} from '../../state/why';
import {
  Button,
  IconButton,
  KEY_RUN_MS,
  Labelled,
  LabelText,
  MenuButton,
  Segmented,
  Select,
  Slider,
  Switch,
  TextField,
  tip,
  toast,
  type OptionSearch,
  type SelectOption,
} from '../../ui/core';
import { handFocus, usingKeyboard } from '../../ui/layers';
import { spokenValue } from '../../ui/spoken';
import { panPlace } from '../audio/pan';
import { usePlace } from '../editor/places';
import { usesText } from '../library/compounds';
import { decodeNotice, soundLossNotice } from '../library/fault';
import { find } from '../search/find';
import { asFont, noMatch } from '../search/things';
import { isPhone } from '../share/device';
import { clipName, KIND_NAME } from '../timeline/describe';
import { compoundTrouble, speedGates, TROUBLE_SAID, troubleInside } from './compound';
import {
  ColorField,
  FieldSubject,
  KeyframeButton,
  KeyframeNav,
  NumberField,
  NumericRow,
  ParamControl,
  Row,
  Section,
  TimecodeField,
  valueOf,
  Withheld,
} from './controls';
import { useLiveClips, useLiveSelect, usePlayheadTick } from './live';
import { endTogether, PictureTrouble } from './PictureTrouble';
import { CurveSection, showCurve } from './CurveSection';
import { hasCurve } from './curve';
import { CrossfadeInspector, removeAndShow, setTransitionLength, TogetherHint } from './CrossfadeInspector';
import { SpeechRow } from './SpeechRow';
import { BeatsRow } from './BeatsRow';
import { ClearVoiceRow } from './ClearVoiceRow';
import { LinkedSoundSection } from './LinkedSoundSection';
import { usePauses } from '../../state/pausesPanel';
import { PausesButton } from '../pauses/PausesButton';
import { PausesPanel } from '../pauses/PausesPanel';
import { LookSection } from './LookSection';
import { ProjectSettingsForm } from './ProjectSettings';
import { RampChips, RampGraph, type RampGraphHandle } from './RampGraph';
import { besideOf, pointAt, rampRange, removePoint, shownPoints, type RampRange } from './rampPoints';
import './inspector.css';

const BLEND_MODES: { value: BlendMode; label: string; group: string }[] = [
  { value: 'normal', label: 'Normal', group: 'Normal' },
  { value: 'darken', label: 'Darken', group: 'Darken' },
  { value: 'multiply', label: 'Multiply', group: 'Darken' },
  { value: 'color-burn', label: 'Colour Burn', group: 'Darken' },
  { value: 'subtract', label: 'Subtract', group: 'Darken' },
  { value: 'lighten', label: 'Lighten', group: 'Lighten' },
  { value: 'screen', label: 'Screen', group: 'Lighten' },
  { value: 'color-dodge', label: 'Colour Dodge', group: 'Lighten' },
  { value: 'add', label: 'Add', group: 'Lighten' },
  { value: 'overlay', label: 'Overlay', group: 'Contrast' },
  { value: 'soft-light', label: 'Soft Light', group: 'Contrast' },
  { value: 'hard-light', label: 'Hard Light', group: 'Contrast' },
  { value: 'difference', label: 'Difference', group: 'Inversion' },
  { value: 'exclusion', label: 'Exclusion', group: 'Inversion' },
  { value: 'hue', label: 'Hue', group: 'Component' },
  { value: 'saturation', label: 'Saturation', group: 'Component' },
  { value: 'color', label: 'Colour', group: 'Component' },
  { value: 'luminosity', label: 'Luminosity', group: 'Component' },
];

/** The panel, or what stands in its place while pauses are looked through. */
export function Inspector() {
  return usePauses((now) => now.place !== null) ? <PausesPanel /> : <Properties />;
}

function Properties() {
  const readOnly = !useSession().canEdit;
  // Access can change while the panel is open.
  const meta = useSessionMeta();
  const selection = useUI((s) => s.selection);
  const selTrans = useUI((s) => s.selectedTransition);
  // The panel is drawn again when what it shows changes, not with every edit elsewhere in the
  // project, and with the playhead only while a value it shows is animated.
  const clips = useLiveClips(selection);
  const transClip = useLiveSelect((p) => (selTrans ? p.clips[selTrans.clipId] : undefined));
  const settings = useLiveSelect((p) => p.settings);
  usePlayheadTick(clips.some((c) => Object.values(c.keyframes).some((keys) => keys.length > 0)));
  // An effect that was asked to be shown is shown by the effects section, which then takes the
  // request away. One that is not on the clip in the panel has nowhere to be shown: it is dropped
  // here, or it would move the panel whenever that clip is selected next.
  const revealed = useUI((s) => s.revealEffects);
  const visual = clips.filter((c) => c.type !== 'audio');
  const shows =
    !(selTrans && transClip) &&
    (visual.length === 1
      ? visual[0].effects.some((fx) => revealed.includes(fx.id))
      : visual.length > 0 && revealed.includes(LOOK_ID) && visual.every((c) => lookOf(c)));
  useEffect(() => {
    if (revealed.length && !shows) useUI.getState().set({ revealEffects: [] });
  }, [revealed, shows]);

  useAskedRow();

  // The picture and the sound of one compound clip are one thing, by the name the timeline has it
  // under. One whose compound clip is gone has no name left.
  const one = useLiveSelect((p) => onlyCompound(p, selection));
  const label = useLiveSelect((p) => (one ? clipLabel(p, one) : null));

  // Somebody who looks into the comments and comes back finds the panel where it was.
  const place = usePlace<HTMLDivElement>('inspector', selTrans ? selTrans.clipId : selection.join(' '));

  let title = 'Project';
  let body: React.ReactNode;
  // The fields of the panel stand for what it shows: these clips, in this order, or this
  // transition. What was typed into one and not applied is not for anything else it comes to show.
  if (selTrans && transClip) {
    const sound = transClip.type === 'audio';
    title = sound ? 'Crossfade' : 'Transition';
    body = (
      <FieldSubject of={`${transClip.id} ${selTrans.side}`}>
        {sound ? (
          <CrossfadeInspector settings={settings} clip={transClip} />
        ) : (
          <TransitionInspector settings={settings} clip={transClip} side={selTrans.side} />
        )}
      </FieldSubject>
    );
  } else if (clips.length) {
    title =
      label ?? (clips.length === 1 ? clips[0].name || KIND_NAME[clips[0].type] : `${clips.length} clips`);
    body = (
      <FieldSubject of={clips.map((c) => c.id).join(' ')}>
        <ClipInspector settings={settings} clips={clips} />
      </FieldSubject>
    );
  } else {
    body = (
      <div className="insp__project">
        <ProjectSettingsForm />
        <p className="form__hint">
          {isPhone()
            ? 'Tap a clip to see its properties.'
            : 'Select a clip to see its properties. Hold Shift to select several and edit them together.'}
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="panel__head">
        <div className="panel__title insp__title">{title}</div>
        {!selTrans && (one || clips.length === 1) && (
          <span className="badge">{one ? 'Compound clip' : KIND_NAME[clips[0].type]}</span>
        )}
        <span className="panel__spacer" />
        {readOnly && <span className="badge">{accessBadge(meta)}</span>}
      </div>
      <div className="panel__body insp" {...place}>
        {body}
      </div>
    </>
  );
}

/**
 * Go to the row that was asked for by name: into view, with the keyboard in its number. It is there
 * a moment later, once the clips it is for are selected and its section is unfolded. Where the number
 * cannot be typed into (the speed of a clip on a ramp, or one that is withheld), the keyboard goes to
 * what can be used in its place, or to what says why not.
 */
function useAskedRow(): void {
  const row = useUI((s) => s.revealRow);
  useEffect(() => {
    if (!row) return;
    let tries = 12;
    let waiting = 0;
    const look = (): void => {
      const found = document
        .querySelector(`.insp [data-row="${row}"]`)
        ?.closest<HTMLElement>('.row, .kfcurve__in');
      if (!found && tries-- > 0) {
        waiting = requestAnimationFrame(look);
        return;
      }
      useUI.getState().set({ revealRow: null });
      if (!found) return;
      if (row === 'curve') showCurve(found);
      else found.scrollIntoView({ block: 'center' });
      const handle = found.querySelector<SVGElement>('[data-first]');
      if (handle && !handle.closest('[inert]')) {
        handle.focus();
        return;
      }
      const field = found.querySelector('input');
      if (field && !field.closest('[inert]')) {
        field.focus();
        field.select();
        return;
      }
      const why = found.closest<HTMLElement>('.withheld[data-off]');
      // A row without a number has buttons of its own. After those come the others of its section.
      const others = [found, found.closest('.section__body')].flatMap((el) => [
        ...(el?.querySelectorAll<HTMLElement>('button, [tabindex="0"]') ?? []),
      ]);
      (why ?? others.find((el) => !el.closest('[inert]')))?.focus();
    };
    waiting = requestAnimationFrame(look);
    return () => cancelAnimationFrame(waiting);
  }, [row]);
}

/**
 * The label of a row in a group that a switch turns on: the colour of the outline, of the shadow.
 * On screen the group is plain from where the row stands. Read out, the row is on its own, and a
 * panel would hold three controls called Colour: there its name begins with the group's.
 */
const part = (of: string, label: string): ReactNode => (
  <>
    <span className="sr-only">{of} </span>
    {label}
  </>
);

// ───────────────────────────────────────────────────────────────── clips ──

function ClipInspector({ settings, clips }: { settings: ProjectSettings; clips: Clip[] }) {
  const visual = clips.filter((c) => c.type !== 'audio');
  const media = clips.filter((c) => c.type === 'video' || c.type === 'image');
  const audio = clips.filter((c) => c.type === 'audio');
  const timed = clips.filter((c) => (c.type === 'video' || c.type === 'audio') && !c.freeze);
  const transformable = visual.filter((c) => c.type !== 'adjustment');
  const moving = clips.filter(hasCurve);
  const first = clips[0];
  const compound = useLiveSelect((p) =>
    onlyCompound(
      p,
      clips.map((c) => c.id),
    ),
  );
  return (
    <div className="rows">
      <ClipSection clips={clips} settings={settings} />
      {compound && <CompoundSection clip={compound} settings={settings} />}
      {first.type === 'text' && first.text && clips.length === 1 && <TextSection clip={first} />}
      {first.type === 'shape' && first.shape && clips.length === 1 && <ShapeSection clip={first} />}
      {first.type === 'solid' && clips.length === 1 && <SolidSection clip={first} />}
      {transformable.length > 0 && <TransformSection clips={transformable} settings={settings} />}
      {visual.length > 0 && <CompositeSection clips={visual} />}
      {media.length > 0 && <CropSection clips={media} />}
      {visual.length > 0 && <MaskSection clips={visual} />}
      {timed.length > 0 && <SpeedSection clips={timed} settings={settings} />}
      {audio.length > 0 ? (
        <AudioSection clips={audio} settings={settings} />
      ) : (
        <LinkedSoundSection clips={clips} />
      )}
      {/* A phone has nothing to grade with: there it is to switch off what somebody has done. */}
      {visual.length > 0 && (!isPhone() || visual[0].grade) && <ColorSummary clips={visual} />}
      {visual.length > 0 && <LookSection clips={visual} />}
      {visual.length === 1 && <EffectsSection key={visual[0].id} clip={visual[0]} />}
      {moving.length > 0 && <CurveSection clips={moving} settings={settings} />}
    </div>
  );
}

/** What the clip is called and where it sits: name, start and length, by number. */
function ClipSection({ clips, settings: s }: { clips: Clip[]; settings: ProjectSettings }) {
  const first = clips[0];
  const ids = clips.map((c) => c.id);
  // One clip of a file, or a shot selected with its linked sound: where everything selected is of
  // one file, what is the matter with that file is said, once.
  const file = clips.every((c) => c.assetId === first.assetId) ? first.assetId : null;
  // A compound clip has the name of what it shows, which is written with what else there is to say
  // of that. It has none but its own where that no longer exists.
  const named = useLiveSelect((p) => isCompound(first) && sequenceOf(p, first.seqId ?? '') !== null);
  // Start and end stand for every clip that is selected, as the length does: of a shot whose sound is
  // out of step with it, the start of the one and the end of the other are not its length apart.
  const end = clipEnd(first);
  const ends = clips.some((c) => clipEnd(c) !== end);
  return (
    <Section id="clip" title="Clip">
      {/* A title is known by its text, which is what the timeline shows for it. */}
      {clips.length === 1 && first.type !== 'text' && !named && (
        <Row label="Name">
          <TextField
            value={first.name}
            onChange={(name) => patchClips([first.id], { name }, true)}
            onFocus={beginGesture}
            ariaLabel="Clip name"
            placeholder={isCompound(first) ? 'Compound clip' : KIND_NAME[first.type]}
          />
        </Row>
      )}
      {file && <MediaTrouble assetId={file} clips={clips} />}
      <PictureTrouble clips={clips} />
      <SyncTrouble clips={clips} />
      <Row label="Start">
        <TimecodeField
          value={Math.min(...clips.map((c) => c.start))}
          mixed={clips.some((c) => c.start !== first.start)}
          fps={s}
          onCommit={(frame) => cmd.moveTo(frame, ids)}
          ariaLabel="Start"
        />
      </Row>
      <Row label="Duration">
        <TimecodeField
          value={first.duration}
          mixed={clips.some((c) => c.duration !== first.duration)}
          min={1}
          fps={s}
          onCommit={(frames) => cmd.setDuration(frames, ids)}
          ariaLabel="Duration"
        />
      </Row>
      <Row label="End">
        <span className="mono insp__read">{ends ? '—' : formatTimecode(end, s)}</span>
      </Row>
    </Section>
  );
}

/**
 * What is inside a compound clip and what can be done with it: the name it has in the library,
 * how often it is used, how long its contents are, and anything that keeps it from being shown or
 * heard. Opening it changes nothing, so someone who may only look has that too.
 */
function CompoundSection({ clip, settings: s }: { clip: Clip; settings: ProjectSettings }) {
  const refused = whyNoEdit(useSessionMeta());
  const editable = refused === null;
  const seq = clip.seqId as ID;
  const name = useLiveSelect((p) => sequenceOf(p, seq)?.name ?? null);
  const uses = useLiveSelect((p) => usesOf(p, seq));
  const length = useLiveSelect((p) => {
    const span = sequenceSpan(p, seq);
    return span ? span.end - span.start : 0;
  });
  const trouble = useLiveSelect((p) => compoundTrouble(p, clip));
  const part = useLiveSelect((p) => troubleInside(p, clip).part);
  const unheard = useLiveSelect((p) => troubleInside(p, clip).unheard);
  // Opening it and taking it apart put something else into the panel: on the key that asks for it,
  // or after a question, which hands the keyboard back to the button first. The keyboard goes on
  // to the way back out, or to what the panel shows then.
  const handOn = (e: React.SyntheticEvent<HTMLElement>) => {
    const pressed = e.target as HTMLElement;
    const next = 'opens' in pressed.dataset ? '.inside__back' : '[aria-label="Inspector"] .section__head';
    handFocus(pressed, () => document.querySelector<HTMLElement>(next));
  };
  return (
    <Section id="compound" title="Compound clip" looking>
      {name !== null && (
        <Row label="Name">
          <SequenceName key={seq} seq={seq} name={name} editable={editable} />
        </Row>
      )}
      {trouble && (
        <p className="insp__trouble" data-trouble={trouble}>
          <TriangleAlert />
          <span>{TROUBLE_SAID[trouble]}</span>
        </p>
      )}
      {part && (
        <p className="insp__trouble" data-trouble="part">
          <TriangleAlert />
          <span>{part}</span>
        </p>
      )}
      {unheard && (
        <div className="insp__trouble" data-trouble="unheard">
          <VolumeOff />
          <div>
            <span>{unheard}</span>
            <Button
              size="sm"
              icon={<Volume2 />}
              off={refused}
              onClick={(e) => {
                handFocus(e.currentTarget, () =>
                  document.querySelector<HTMLElement>('[aria-label="Inspector"] .section__head'),
                );
                cmd.addCompoundSound(clip.id);
              }}
            >
              Add its sound
            </Button>
          </div>
        </div>
      )}
      {name !== null && (
        <>
          <Row label="In project">
            <span className="insp__read">{usesText(uses)}</span>
          </Row>
          <Row label="Length">
            <span className="mono insp__read">{formatTimecode(length, s)}</span>
          </Row>
          <div className="insp__acts" onKeyDown={handOn} onFocus={handOn}>
            <Button size="sm" icon={<CornerRightDown />} data-opens onClick={() => cmd.openCompound(clip.id)}>
              Open
            </Button>
            <Button
              size="sm"
              icon={<Ungroup />}
              off={refused}
              onClick={() => void cmd.takeApart(clip.id)}
              {...tip('Put its contents back on this timeline', shortcutOf('take-apart'))}
            >
              Take apart
            </Button>
            <Button
              size="sm"
              icon={<CopyPlus />}
              off={refused}
              onClick={() => cmd.makeIndependent(clip.id)}
              {...tip('Give this clip its own copy, so that changing it changes no other clip')}
            >
              Make independent copy
            </Button>
          </div>
        </>
      )}
    </Section>
  );
}

/**
 * The name of a compound clip in the library, which every clip that shows it goes by. It is taken
 * on Enter and when the field is left; Escape gives it up, and so does a name with nothing in it.
 */
function SequenceName({ seq, name, editable }: { seq: ID; name: string; editable: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const abandoned = useRef(false);
  const take = () => {
    if (typed !== null && !abandoned.current && typed.trim()) cmd.renameSequence(seq, typed);
    abandoned.current = false;
    setTyped(null);
  };
  const latest = useRef(take);
  useLayoutEffect(() => {
    latest.current = take;
  });
  // A press on another clip selects that clip, and the field is gone before the focus has moved:
  // like a timecode, the name is taken the moment a press elsewhere begins.
  const pending = typed !== null;
  useLayoutEffect(() => {
    if (!pending) return;
    const settle = (e: PointerEvent) => {
      if (!(e.target instanceof Node && box.current?.contains(e.target))) latest.current();
    };
    window.addEventListener('pointerdown', settle, true);
    return () => window.removeEventListener('pointerdown', settle, true);
  }, [pending]);
  return (
    <div
      ref={box}
      className="insp__name"
      inert={!editable}
      onKeyDownCapture={(e) => {
        if (e.key === 'Escape') abandoned.current = true;
        // The Enter that ends a word being composed is not yet the end of the name.
        else if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.target as HTMLElement).blur();
      }}
    >
      <TextField value={typed ?? name} onChange={setTyped} onBlur={take} ariaLabel="Compound clip name" />
    </div>
  );
}

/**
 * Why the clips have no picture to show or no sound to play, where that is the doing of the file
 * they are all of. The timeline marks such a clip with a chip (Offline, Unsupported, No decoder or
 * Needs HTTPS); here, where the clip is looked at, it is said in words, by the rule the timeline
 * and the media pool go by. The line is drawn again when its own answer changes, not with every
 * step of an upload or every file that is opened.
 *
 * A clip that plays, and was found in the preview to be without a part of its sound (the mark on
 * the timeline says Sound gap or Sound stops), gets a sentence of its own, and under it where the
 * silence begins and what the decoder said.
 */
function MediaTrouble({ assetId, clips }: { assetId: string; clips: Clip[] }) {
  const session = useSession();
  const { shared } = useSessionMeta();
  const asset = useLiveSelect((p) => p.assets[assetId]);
  const offline = useSyncExternalStore(
    session.media.subscribe,
    () => !asset || !mediaAvailable(asset, session.media.get(assetId), shared),
  );
  const arriving = useArriving().get(assetId);
  const arrival = asset && offline ? arriving : undefined;
  const lacking = useOfflineNotice(asset);
  const fault = useSyncExternalStore(session.thumbs.subscribeFaults, () => session.thumbs.fault(assetId));
  // What the preview has found out about the sound of clips comes as the same news.
  useSyncExternalStore(session.thumbs.subscribeFaults, session.thumbs.getFaultsVersion);
  // Of what cannot be decoded, the part these clips show: a sound clip is not told about a picture.
  const undecodable = {
    picture: !!fault?.picture && clips.some((c) => c.type !== 'audio'),
    sound: !!fault?.sound && clips.some((c) => c.type === 'audio'),
  };
  const whole = offline || undecodable.picture || undecodable.sound;
  // Sound that is lost in part, of clips that have their sound otherwise.
  const project = session.effectiveProject();
  const said = endTogether(session.thumbs, clips, project);
  const gaps =
    offline || undecodable.sound
      ? []
      : clips.flatMap((clip) =>
          session.thumbs
            .soundLost(clip, project)
            .filter((gap) => !gap.cut || !said.has(clip.id))
            .map((gap) => ({ clip, gap })),
        );
  // Beside more than one sound clip, the sentence says which of them it is about.
  const several = clips.filter((c) => c.type === 'audio').length > 1;
  return (
    <>
      {whole && (
        <p className="insp__trouble" data-coming={arrival && ''}>
          {arrival ? <CloudUpload /> : offline ? <CloudOff /> : <FileWarning />}
          <span>
            {arrival
              ? `${arrivalNotice(arrival, 'this file')}. It appears here by itself.`
              : !asset || offline
                ? lacking
                : decodeNotice(asset, undecodable)}
            {!offline && undecodable.sound && fault?.cause && (
              <span className="insp__cause">
                Cause: <span className="mono">{fault.cause}</span>
              </span>
            )}
          </span>
        </p>
      )}
      {gaps.map(({ clip, gap }) => {
        const timecode = gap.frame === null ? null : formatTimecode(gap.frame, project.settings);
        return (
          <p
            key={`${clip.id} ${gap.lost}${gap.cut ? ' cut' : ''}`}
            className="insp__trouble"
            data-sound-lost={gap.lost}
          >
            <TriangleAlert />
            <span>
              {soundLossNotice(gap.lost, several ? clipName(clip) : null, gap.cut)}
              {gap.frame !== null && (
                <span className="insp__cause">
                  At{' '}
                  <button
                    type="button"
                    className="insp__linkbtn mono"
                    aria-label={`Move the playhead to ${timecode}`}
                    onClick={() => cmd.seek(gap.frame!)}
                  >
                    {timecode}
                  </button>
                </span>
              )}
              {gap.cause && (
                <span className="insp__cause">
                  Cause: <span className="mono">{gap.cause}</span>
                </span>
              )}
            </span>
          </p>
        );
      })}
    </>
  );
}

/**
 * That picture and sound of the shot that is selected have come apart, by how much, and the two ways
 * back. The clips in the timeline carry the number; what each way does is said here.
 */
function SyncTrouble({ clips }: { clips: Clip[] }) {
  const { canEdit } = useSession();
  const [first] = clips;
  const shot = first.linkId !== null && clips.every((c) => c.linkId === first.linkId);
  // It is the sound that goes to the picture, unless the picture is all that is selected.
  const { id } = clips.find((c) => c.type === 'audio') ?? first;
  const frames = useLiveSelect((p) => (shot && p.clips[id] ? (driftOf(p, p.clips[id])?.frames ?? 0) : 0));
  const clip = clips.find((c) => c.id === id);
  if (!clip || !frames) return null;
  const which = clip.type === 'audio' ? 'sound' : 'picture';
  return (
    <div className="insp__trouble" data-sync>
      <Unlink2 />
      <span>
        Out of sync: this {which} is {driftSpoken(clip, frames)}.
        {canEdit && (
          <span className="insp__acts">
            <Button
              size="sm"
              onClick={() => cmd.putInSync('move', id)}
              {...tip(`Moves the ${which} along the timeline`)}
            >
              Move into sync
            </Button>
            <Button
              size="sm"
              onClick={() => cmd.putInSync('slip', id)}
              {...tip(
                `Leaves the ${which} in its place and shifts what it ${which === 'sound' ? 'plays' : 'shows'}`,
              )}
            >
              Slip into sync
            </Button>
          </span>
        )}
      </span>
    </div>
  );
}

function TransformSection({ clips, settings }: { clips: Clip[]; settings: ProjectSettings }) {
  const ids = clips.map((c) => c.id);
  const [linked, setLinked] = useState(true);
  const first = clips[0];
  // Null where they do not fit in one way: there is none to show then, and none to give to the others.
  const files = clips.filter((c) => c.type === 'video' || c.type === 'image');
  const fit = files.every((c) => c.fit === files[0].fit) ? files[0]?.fit : null;
  const { width, height } = settings;
  const reset = () =>
    patchClips(ids, (c) => ({
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      anchorX: 0.5,
      anchorY: 0.5,
      keyframes: stripKeys(c, ['x', 'y', 'scaleX', 'scaleY', 'rotation']),
    }));
  return (
    <Section
      id="transform"
      title="Transform"
      actions={
        <IconButton small label="Reset transform" onClick={reset}>
          <RotateCcw />
        </IconButton>
      }
    >
      <NumericRow
        clips={clips}
        path="x"
        label="Position X"
        scale={width}
        step={1 / width}
        precision={0}
        suffix="px"
        defaultValue={0}
      />
      <NumericRow
        clips={clips}
        path="y"
        label="Position Y"
        scale={height}
        step={1 / height}
        precision={0}
        suffix="px"
        defaultValue={0}
      />
      {linked ? (
        <LinkedScale clips={clips} onUnlink={() => setLinked(false)} />
      ) : (
        <>
          <NumericRow
            clips={clips}
            path="scaleX"
            label="Scale X"
            scale={100}
            step={0.005}
            precision={1}
            suffix="%"
            defaultValue={1}
            slider
            min={0}
            max={4}
          />
          <NumericRow
            clips={clips}
            path="scaleY"
            label="Scale Y"
            scale={100}
            step={0.005}
            precision={1}
            suffix="%"
            defaultValue={1}
            slider
            min={0}
            max={4}
          />
          <Row label="">
            <Button size="sm" variant="ghost" icon={<Link2 />} onClick={() => setLinked(true)}>
              Link scale
            </Button>
          </Row>
        </>
      )}
      <NumericRow
        clips={clips}
        path="rotation"
        label="Rotation"
        step={0.25}
        precision={1}
        suffix="°"
        defaultValue={0}
        slider
        min={-180}
        max={180}
        origin={0}
        // Keyframed rotation counts whole turns (a spin from 0° to 720°), so the number is not
        // held to the half turn either way that the slider covers.
        numberRange={clips.some((c) => c.keyframes.rotation?.length) ? [-3600, 3600] : undefined}
      />
      {/* What a compound clip shows has the size of the frame: it fits in every way there is. */}
      {(first.type === 'video' || first.type === 'image') && !clips.some(isCompound) && (
        <Row label="Fit">
          <Select<FitMode>
            value={fit}
            options={[...FIT_NAMES]}
            onChange={(fit) => patchClips(ids, { fit })}
          />
          {/* One that is stretched or has its own size is so because of that one picture. */}
          {fit && fit !== 'stretch' && fit !== 'none' && (
            <IconButton label="Use for all clips" onClick={() => cmd.fitLike(first.id)}>
              <CopyCheck />
            </IconButton>
          )}
        </Row>
      )}
      <Row label="Flip" name="flip">
        <IconButton
          label="Flip horizontally"
          active={first.flipH}
          onClick={() => patchClips(ids, { flipH: !first.flipH })}
        >
          {/* Lucide names its icons for the line they are mirrored in, and not for the way the picture goes. */}
          <TrianglesCenterlineDashedVertical />
        </IconButton>
        <IconButton
          label="Flip vertically"
          active={first.flipV}
          onClick={() => patchClips(ids, { flipV: !first.flipV })}
        >
          <TrianglesCenterlineDashedHorizontal />
        </IconButton>
      </Row>
    </Section>
  );
}

/** Uniform scale: one control drives both axes (each keeps its own sign, so flips survive). */
function LinkedScale({ clips, onUnlink }: { clips: Clip[]; onUnlink: () => void }) {
  const ids = clips.map((c) => c.id);
  const first = clips[0];
  const v = Math.abs(valueOf(first, 'scaleX', 1));
  const set = (val: number) => setScale(ids, val);
  return (
    <Labelled className="row">
      <div className="row__label" data-row="scaleX">
        <KeyframeButton clips={clips} paths={['scaleX', 'scaleY']} label="Scale" fallback={1} />
        <LabelText>Scale</LabelText>
        <button
          className="insp__link hit"
          onClick={onUnlink}
          aria-label="Unlink scale axes"
          {...tip('Scale X and Y separately')}
        >
          <Unlink2 />
        </button>
      </div>
      <div className="row__ctrl">
        <Slider
          value={Math.min(4, v)}
          min={0}
          max={4}
          onChange={set}
          onStart={beginGesture}
          defaultValue={1}
          valueText={(v) => spokenValue(v, { scale: 100, precision: 1, suffix: '%' })}
        />
        <KeyframeNav clip={first} path="scaleX" label="Scale" />
        <NumberField
          value={v}
          onChange={set}
          onStart={beginGesture}
          min={0}
          max={50}
          step={0.005}
          scale={100}
          precision={1}
          suffix="%"
          defaultValue={1}
          ariaLabel="Scale"
        />
      </div>
    </Labelled>
  );
}

function CompositeSection({ clips }: { clips: Clip[] }) {
  const ids = clips.map((c) => c.id);
  return (
    <Section id="composite" title="Opacity & Blend">
      <NumericRow
        clips={clips}
        path="opacity"
        label="Opacity"
        scale={100}
        step={0.005}
        precision={0}
        suffix="%"
        defaultValue={1}
        slider
        min={0}
        max={1}
      />
      {clips[0].type !== 'adjustment' && (
        <Row label="Blend mode" name="blend">
          <Select<BlendMode>
            value={clips[0].blend}
            options={BLEND_MODES}
            onChange={(blend) => patchClips(ids, { blend })}
          />
        </Row>
      )}
    </Section>
  );
}

function CropSection({ clips }: { clips: Clip[] }) {
  const p = {
    scale: 100,
    step: 0.002,
    precision: 1,
    suffix: '%',
    defaultValue: 0,
    slider: true,
    min: 0,
    max: 1,
  } as const;
  return (
    <Section id="crop" title="Crop" defaultCollapsed>
      <NumericRow clips={clips} path="cropL" label="Left" {...p} />
      <NumericRow clips={clips} path="cropR" label="Right" {...p} />
      <NumericRow clips={clips} path="cropT" label="Top" {...p} />
      <NumericRow clips={clips} path="cropB" label="Bottom" {...p} />
    </Section>
  );
}

function MaskSection({ clips }: { clips: Clip[] }) {
  const ids = clips.map((c) => c.id);
  const mask = clips[0].mask;
  const set = (patch: Partial<Mask>, merge = true) =>
    patchClips(ids, (c) => ({ mask: { ...(c.mask ?? DEFAULT_MASK), ...patch } }), merge);
  const num = (key: keyof Mask, label: string, min: number, max: number, scale = 100, suffix = '%') => (
    <Row label={label}>
      <Slider
        value={(mask?.[key] as number) ?? 0}
        min={min}
        max={max}
        onChange={(v) => set({ [key]: v })}
        onStart={beginGesture}
        defaultValue={DEFAULT_MASK[key] as number}
        valueText={(v) => spokenValue(v, { scale, suffix })}
      />
      <NumberField
        value={(mask?.[key] as number) ?? 0}
        onChange={(v) => set({ [key]: v })}
        onStart={beginGesture}
        min={min}
        max={max}
        step={(max - min) / 400}
        scale={scale}
        precision={scale === 1 ? 0 : 0}
        suffix={suffix}
      />
    </Row>
  );
  return (
    <Section id="mask" title="Mask" defaultCollapsed>
      <Row label="Shape" stack="auto" name="mask">
        <Segmented
          block
          value={mask ? mask.type : 'none'}
          options={[
            { value: 'none', label: 'None' },
            { value: 'rect', label: 'Rectangle' },
            { value: 'ellipse', label: 'Ellipse' },
          ]}
          onChange={(v) =>
            patchClips(ids, (c) =>
              v === 'none' ? withoutMask(c) : { mask: { ...(c.mask ?? DEFAULT_MASK), type: v } },
            )
          }
        />
      </Row>
      {mask && (
        <>
          {num('x', 'Centre X', 0, 1)}
          {num('y', 'Centre Y', 0, 1)}
          {num('w', 'Width', 0, 2)}
          {num('h', 'Height', 0, 2)}
          {num('rotation', 'Rotation', -180, 180, 1, '°')}
          {num('feather', 'Feather', 0, 0.5)}
          {mask.type === 'rect' && num('radius', 'Roundness', 0, 1)}
          <Row label="Invert">
            <Switch checked={mask.invert} onChange={(invert) => set({ invert }, false)} label="Invert mask" />
          </Row>
        </>
      )}
    </Section>
  );
}

function SpeedSection({ clips, settings }: { clips: Clip[]; settings: ProjectSettings }) {
  const first = clips[0];
  // A ramp is one for a clip and everything linked to it, and is named for one of them: the
  // picture, where there is one. Which clip that is, and whether sound is among what a change
  // reaches, is not said by the selected clips alone, so the section reads the project as it is
  // shown, and what linked selection makes of the selection.
  const project = useLiveSelect((p) => p);
  const linked = useUI((s) => s.linkedSelection);
  const groups = rampGroups(project, effectiveSelection(project));
  // A track that has just been locked takes its clips out of the selection, a moment after the
  // panel is drawn with them: nothing is reached then, and the first clip stands for itself.
  const group = groups[0] ?? rampGroups(project, [first.id])[0] ?? [first.id];
  const lead = project.clips[rampLead(project, group)] ?? first;
  const ramp = lead.ramp;
  // The points of a ramp are shaped for one clip at a time: a shape, a speed or the direction is
  // set on all that is selected.
  const several = groups.length > 1;
  const sounds = groups
    .flat()
    .map((id) => project.clips[id])
    .filter((c) => c.type === 'audio');
  // The sound of a compound clip plays at normal speed or not at all: it has no pitch to keep, and
  // what would take it off normal speed is refused. Such controls are out of reach and say why.
  const sound = sounds.some(isCompound) ? undefined : sounds[0];
  const gates = speedGates(project, linked ? groups.flat() : effectiveSelection(project), groups);
  const whyId = useId();
  const refusal = (why: string | null) =>
    why === null
      ? undefined
      : { 'aria-disabled': true, 'aria-describedby': whyId, ...tip(why), onClick: undefined };
  // Folded for a clip that plays at normal speed, and opened once it no longer does. It never folds
  // by itself while the clip is shown: a drag that passes through 100% would lose the section from
  // under the pointer.
  const plain = first.speed === 1 && !first.reverse && !ramp;
  const [shown, setShown] = useState({ id: first.id, folded: plain });
  if (shown.id !== first.id) setShown({ id: first.id, folded: plain });
  else if (shown.folded && !plain) setShown({ id: first.id, folded: false });
  // One interaction with a control is one gesture and one undo step: what counts is where it
  // ends, not the way there. The slider's double-click reset comes without a start of its own, so
  // it belongs to the press before it.
  const gesture = useRef<SpeedGesture | null>(null);
  // The clips and markers as the gesture under way found them: what each of its steps is planned on.
  const found = useRef<Pick<Project, 'clips' | 'markers'> | null>(null);
  // The gesture whose outcome has been said, so that a second end of the same one says nothing.
  const told = useRef<SpeedGesture | null>(null);
  const offer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const begin = () => {
    gesture.current = null;
    clearTimeout(offer.current);
  };
  // With ripple editing on, what follows the clips moves with their ends, as it does for the
  // speed presets and the clip menu. Without it a clip stops at the next one. A step is one speed
  // for the selected clips, or the points of a ramp for the clip it is named for: a ramp reaches
  // everything linked to that clip, and the gesture is told so from its first step.
  const change = (asked: Retime) => {
    const store = currentSession()?.store;
    if (!store) return;
    const { rippleMode, markersFollow, linkedSelection } = useUI.getState();
    const step: Retime = 'ramps' in asked ? asked : { ...asked, linked: linkedSelection };
    const before = store.get();
    const ids = effectiveSelection(before);
    const g = speedGesture(gesture.current, before, ids, {
      ripple: rippleMode,
      markers: markersFollow,
      ramp: 'ramps' in step,
      held: stretchesOf(before, ids),
    });
    if (g !== gesture.current) {
      beginGesture();
      found.current = { clips: before.clips, markers: before.markers };
    }
    commit(speedEdits(g, store.get(), step), true);
    gesture.current = speedStepped(g, store.get(), step);
  };
  // A gesture that left a clip cut short at the next one says so, and offers to make room. One
  // that ripples moved what follows out of the way instead; where that was refused, the clip
  // stopped at the next one all the same, and the reason is said once, for where the gesture
  // ended. So is the reason why nothing changed at all: a clip that had to follow is on a locked
  // track.
  const end = (rested = false) => {
    const g = gesture.current;
    clearTimeout(offer.current);
    if (!g?.last) return;
    const { last, held: stretches = {} } = g;
    const after = currentSession()?.store.get();
    if (after) keepStretches(after, stretches);
    const say = () => {
      const p = currentSession()?.store.get();
      if (!p) return;
      // What there is to say is about the clips as the gesture left them. Something else may have
      // re-timed them since (the point removed, a preset, an undo): that has said its own.
      const now = { ripple: !!g.ripple, markers: !!g.ripple?.from.markers, ramp: !!g.starts };
      if (speedGesture(g, p, g.ids, now) !== g) return;
      const locked = retimeRefusal(p, g.ids, last);
      if (locked) {
        if (told.current !== g) toast(locked, 'info');
        told.current = g;
        return;
      }
      if (!g.ripple) {
        cmd.offerSpeedRoom(speedGestureCutShort(g, p), stretches);
        return;
      }
      if (!found.current || told.current === g) return;
      told.current = g;
      // The plan of the gesture's last step, asked once more for its reason.
      const { refused } = speedRippleEdits({ ...p, ...found.current }, g.ids, last);
      if (refused) toast(refused);
    };
    // With the keyboard the offer waits a moment: every arrow key pressed in the number field is a
    // gesture of its own, and more may follow. A run of keys on a point of the ramp has rested by
    // the time it ends, and a drag is over when the pointer lets go.
    if (rested || !usingKeyboard()) say();
    else offer.current = setTimeout(say, KEY_RUN_MS);
  };
  // On a ramp the clip has no one speed to set: the row shows what the ramp comes to over the
  // clip, and the points are where it is changed.
  const speed = ramp ? meanSpeed(lead, project) : first.speed;
  // The chosen point of the ramp, by its place in the media of the clip it was chosen on.
  const [chosen, setChosen] = useState<{ id: ID; m: number } | null>(null);
  const graph = useRef<RampGraphHandle>(null);
  // While a point is dragged or worked with the keys, the graph keeps to the stretch of media the
  // gesture found: every step rounds the clip to whole frames, and a graph that followed would
  // breathe under the pointer.
  const [held, setHeld] = useState<{ id: ID; range: RampRange } | null>(null);
  if (held && (held.id !== lead.id || !ramp)) setHeld(null);
  // The stretch a clip plays is a matter of the clip and of the frame rate alone.
  const plays = useMemo(() => rampRange(lead, project), [lead, project.settings]);
  const range = held?.id === lead.id ? held.range : plays;
  // Only a point the graph shows is the chosen one. A point that has come to lie beyond what the
  // clip plays (the clip was trimmed, or the next one cut it short) is out of reach, and is not
  // removed unseen; it is the chosen one again when the clip plays that far once more.
  const drawn = ramp ? shownPoints(ramp, range) : [];
  const picked = chosen?.id === lead.id ? drawn[pointAt(drawn, chosen.m)] : undefined;
  const at = picked?.index ?? -1;
  const addPoint = () => {
    const m = cmd.addRampPoint();
    if (m === null) return;
    setChosen({ id: lead.id, m });
    if (usingKeyboard()) graph.current?.focusPoint(m);
  };
  const removePointAt = () => {
    const next = ramp && removePoint(ramp, at);
    if (!ramp || !next) return;
    // Someone working by keyboard goes on from the point beside it, once it is gone.
    const beside = besideOf(drawn, at);
    cmd.setRampPoints(next);
    if (usingKeyboard() && beside) graph.current?.focusPoint(beside.m, ramp[at].m);
  };
  // Sound that keeps its pitch is stretched, and the stretch has its limits.
  let pitchNote: string | null = null;
  if (sound?.keepPitch === true) {
    const { lo, hi } = speedRange(sound, project);
    if (!sound.ramp && (sound.speed > 10 || sound.speed < 0.1))
      pitchNote = 'Beyond 1000% or under 10% the pitch follows the speed.';
    else if (hi > 4 || lo < 0.25)
      pitchNote = 'Beyond 400% or under 25% the sound stays in time but turns rough.';
  }
  return (
    <Section id="speed" title="Speed" defaultCollapsed={shown.folded}>
      <Withheld why={gates.speed ?? (ramp ? RAMP_SETS_THIS : null)} name="Speed">
        <Row label="Speed" name="speed">
          <Slider
            value={Math.log2(speed)}
            min={-3}
            max={4}
            onStart={begin}
            onEnd={end}
            onChange={(v) => change({ speed: Math.round(Math.pow(2, v) * 100) / 100 })}
            origin={0}
            defaultValue={0}
            disabled={!!ramp}
            valueText={(v) =>
              `${spokenValue(2 ** v, { scale: 100, suffix: '%' })}${ramp ? ' on average' : ''}`
            }
          />
          <NumberField
            value={speed}
            onStart={begin}
            onEnd={end}
            onChange={(v) => change({ speed: v })}
            min={0.05}
            max={100}
            step={0.01}
            scale={100}
            precision={0}
            suffix="%"
            defaultValue={1}
            disabled={!!ramp}
            ariaLabel="Speed"
          />
        </Row>
      </Withheld>
      {(gates.speed ?? gates.ramp) && (
        <span id={whyId} hidden>
          {gates.speed ?? gates.ramp}
        </span>
      )}
      <Row label="Presets" wrap>
        {[0.25, 0.5, 1, 2, 4].map((v) => (
          <button
            key={v}
            className="chip"
            aria-pressed={!ramp && first.speed === v}
            onClick={() => cmd.setSpeed(v)}
            {...(v === 1 ? undefined : refusal(gates.speed))}
          >
            {v}×
          </button>
        ))}
      </Row>
      <Row label="Ramp" stack>
        <RampChips
          pressed={ramp ? (shapeOf(ramp, lead.reverse) ?? 'custom') : 'none'}
          onPick={(choice) => cmd.setRamp(choice)}
          refusal={refusal(gates.ramp)}
        />
      </Row>
      {ramp && (
        <div className="ramp">
          <RampGraph
            ref={graph}
            clip={lead}
            project={project}
            range={range}
            chosen={at < 0 ? null : ramp[at].m}
            onChoose={(m) => setChosen(m === null ? null : { id: lead.id, m })}
            onStart={() => {
              begin();
              setHeld({ id: lead.id, range: plays });
            }}
            onChange={(points: RampPoint[]) => change({ ramps: { [lead.id]: points } })}
            onEnd={() => {
              setHeld(null);
              end(true);
            }}
            onSet={(points) => cmd.setRampPoints(points)}
            onSeek={(frame) => cmd.seek(frame)}
            inert={several || gates.ramp !== null}
          />
          {several ? (
            <p className="ramp__note">Select one clip to shape its ramp.</p>
          ) : (
            <div className="ramp__foot">
              <Button size="sm" variant="ghost" icon={<Plus />} off={gates.ramp} onClick={addPoint}>
                Add point
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<Minus />}
                off={gates.ramp ?? (at < 0 ? POINT_FIRST : ramp.length <= 2 && TWO_POINTS)}
                onClick={removePointAt}
              >
                Remove point
              </Button>
            </div>
          )}
        </div>
      )}
      {/* Playing forwards again is never refused. */}
      <Withheld why={first.reverse ? null : gates.reverse} name="Reverse">
        <Row label="Reverse">
          <Switch checked={first.reverse} onChange={(r) => cmd.setReverse(r)} label="Reverse" />
        </Row>
      </Withheld>
      {sound && (
        <>
          <Row label="Keep pitch">
            <Switch
              checked={sound.keepPitch === true}
              onChange={(on) => cmd.setKeepPitch(on)}
              label="Keep pitch"
            />
          </Row>
          {pitchNote && <p className="ramp__hint">{pitchNote}</p>}
        </>
      )}
      <Row label="Length at this speed" long>
        <span className="mono insp__read">{formatTimecode(first.duration, settings)}</span>
      </Row>
    </Section>
  );
}

function AudioSection({ clips, settings }: { clips: Clip[]; settings: ProjectSettings }) {
  const ids = clips.map((c) => c.id);
  const first = clips[0];
  const fps = settings.fpsNum / settings.fpsDen;
  const fade = (key: 'fadeIn' | 'fadeOut', label: string) => (
    <Row label={label}>
      <Slider
        value={first[key] / fps}
        min={0}
        max={Math.min(10, first.duration / fps)}
        onChange={(v) => patchClips(ids, (c) => ({ [key]: Math.min(c.duration, Math.round(v * fps)) }), true)}
        onStart={beginGesture}
        defaultValue={0}
        valueText={(v) => spokenValue(v, { precision: 2, suffix: 's' })}
      />
      <NumberField
        value={first[key] / fps}
        onChange={(v) =>
          patchClips(ids, (c) => ({ [key]: Math.min(c.duration, Math.max(0, Math.round(v * fps))) }), true)
        }
        onStart={beginGesture}
        min={0}
        max={first.duration / fps}
        step={0.02}
        precision={2}
        suffix="s"
        defaultValue={0}
      />
    </Row>
  );
  return (
    <Section id="audio" title="Audio">
      <NumericRow
        clips={clips}
        path="volume"
        label="Volume"
        step={0.1}
        precision={1}
        suffix="dB"
        defaultValue={0}
        slider
        min={-48}
        max={12}
        origin={0}
      />
      <NumericRow
        clips={clips}
        path="pan"
        label="Pan"
        valueText={panPlace}
        step={0.01}
        precision={2}
        defaultValue={0}
        slider
        min={-1}
        max={1}
        origin={0}
      />
      {fade('fadeIn', 'Fade in')}
      {fade('fadeOut', 'Fade out')}
      <Row label="Mute">
        <Switch
          checked={first.audioMuted}
          onChange={(audioMuted) => patchClips(ids, { audioMuted })}
          label="Mute clip"
        />
      </Row>
      <ClearVoiceRow clips={clips} />
      <PausesButton ids={ids} />
      <BeatsRow clips={clips} />
      <SpeechRow clips={clips} />
      {/* Loudness is measured of a file, and a compound clip has none. */}
      {!clips.some(isCompound) && (
        <Row label="Loudness">
          <MenuButton
            className="btn btn--sm"
            label="Normalise loudness"
            items={[
              { heading: 'Set the gain so the clip plays at' },
              { label: '−14 LUFS · streaming, social', onSelect: () => void cmd.normalizeLoudness(-14) },
              { label: '−16 LUFS · podcast, mobile', onSelect: () => void cmd.normalizeLoudness(-16) },
              { label: '−23 LUFS · broadcast (EBU R 128)', onSelect: () => void cmd.normalizeLoudness(-23) },
            ]}
          >
            Normalise…
          </MenuButton>
        </Row>
      )}
    </Section>
  );
}

function ColorSummary({ clips }: { clips: Clip[] }) {
  const ids = clips.map((c) => c.id);
  const first = clips[0];
  const active = !!first.grade && first.grade.enabled && !isNeutralGrade(first.grade);
  return (
    <Section id="colorsum" title="Colour">
      <Row label="Grade">
        <span className="insp__read">{active ? 'Graded' : 'No grade'}</span>
        <span style={{ flex: 1 }} />
        {first.grade && (
          <Switch
            checked={first.grade.enabled}
            onChange={(enabled) =>
              patchClips(ids, (c) => (c.grade ? { grade: { ...c.grade, enabled } } : {}))
            }
            label="Enable grade"
          />
        )}
      </Row>
      {!isPhone() && (
        <Button block icon={<Palette />} onClick={() => useUI.getState().set({ workspace: 'color' })}>
          Open in Colour workspace
        </Button>
      )}
    </Section>
  );
}

// ─────────────────────────────────────────────────────────────── effects ──

function EffectsSection({ clip }: { clip: Clip }) {
  const ids = [clip.id];
  // The look of the clip is one of its effects as well, and has a section of its own.
  const effects = effectsOf(clip);
  // An effect slides into the list when it is added. Those the clip had when it was selected are
  // simply there: a press that starts a drag in the timeline selects, and nothing else may move.
  const [had] = useState(() => new Set(clip.effects.map((fx) => fx.id)));
  // The effect someone has just added from the library, the palette or by dropping it on the
  // clip. The section is the last of the panel and usually out of view: the new effect is brought
  // into it, where its controls and its arrival can be seen. Only what was asked for here moves
  // the panel: an effect a collaborator adds, or one an undo brings back, leaves it where it is.
  const asked = useUI((s) => s.revealEffects);
  const shown = effects.find((fx) => asked.includes(fx.id))?.id;
  const reveal = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    el.scrollIntoView({ block: 'nearest' });
    useUI.getState().set({ revealEffects: [] });
    // It changes nothing yet: whoever added it with the keyboard goes on at its first slider.
    if (usingKeyboard() && el.dataset.neutral) el.querySelector<HTMLElement>('.fxitem__body input')?.focus();
  }, []);
  /** What each is called by its buttons. Of two that are of one kind, the second is `Blur 2`. */
  const names = effects.map((fx, i) => {
    const name = getEffectDef(fx.type)?.name ?? fx.type;
    const before = effects.slice(0, i).filter((other) => other.type === fx.type).length;
    return before ? `${name} ${before + 1}` : name;
  });
  const move = (id: ID, dir: -1 | 1) =>
    patchClips(ids, (c) => {
      const list = c.effects.slice();
      // Past the next one that is listed: a look between the two is not to be seen here.
      const seen = effectsOf(c);
      const other = seen[seen.findIndex((fx) => fx.id === id) + dir];
      const i = list.findIndex((fx) => fx.id === id);
      const j = other ? list.indexOf(other) : -1;
      if (i < 0 || j < 0) return {};
      [list[i], list[j]] = [list[j], list[i]];
      return { effects: list };
    });
  return (
    <Section
      id="effects"
      open={shown !== undefined}
      title={
        <>
          Effects{' '}
          {effects.length > 0 && (
            <span className="badge badge--accent" style={{ marginLeft: 4 }}>
              {effects.length}
            </span>
          )}
        </>
      }
      actions={
        <IconButton small label="Browse effects" onClick={() => cmd.openLibrary('effects')}>
          <Sparkles />
        </IconButton>
      }
    >
      {effects.length === 0 && (
        <div className="insp__empty">
          {isPhone() ? 'There are none yet: ' : 'Drag an effect from the library onto a clip, or '}
          <button className="insp__linkbtn" onClick={() => cmd.openLibrary('effects')}>
            browse effects
          </button>
          .
        </div>
      )}
      {effects.map((fx, i) => {
        const def = getEffectDef(fx.type);
        return (
          <div
            key={fx.id}
            ref={fx.id === shown ? reveal : undefined}
            className="fxitem"
            data-off={!fx.enabled}
            data-added={!had.has(fx.id) || undefined}
            data-neutral={def?.neutral || undefined}
          >
            <div className="fxitem__head">
              <Switch
                checked={fx.enabled}
                onChange={(enabled) =>
                  patchClips(ids, (c) => ({
                    effects: c.effects.map((e) => (e.id === fx.id ? { ...e, enabled } : e)),
                  }))
                }
                label={`Enable ${names[i]}`}
              />
              <span className="fxitem__name">{def?.name ?? fx.type}</span>
              <IconButton
                small
                label={`Move ${names[i]} up`}
                off={i === 0 && FIRST_ALREADY}
                onClick={() => move(fx.id, -1)}
              >
                <ArrowUp />
              </IconButton>
              <IconButton
                small
                label={`Move ${names[i]} down`}
                off={i === effects.length - 1 && LAST_ALREADY}
                onClick={() => move(fx.id, 1)}
              >
                <ArrowDown />
              </IconButton>
              <IconButton
                small
                className="fxitem__remove"
                label={`Remove ${names[i]}`}
                onClick={(e) => {
                  // The button goes with its effect. The keyboard moves on to the effect that takes
                  // its place, or to the last one, or to where effects are added from.
                  const section = e.currentTarget.closest('.section');
                  handFocus(e.currentTarget, () => {
                    const left = section?.querySelectorAll<HTMLElement>('.fxitem__remove');
                    return (
                      left?.[Math.min(i, left.length - 1)] ??
                      section?.querySelector<HTMLElement>('[aria-label="Browse effects"]')
                    );
                  });
                  patchClips(ids, (c) => removeEffect(c, fx.id));
                }}
              >
                <Trash2 />
              </IconButton>
            </div>
            {def && fx.enabled && (
              <div className="fxitem__body">
                {def.params.map((p) => (
                  <ParamControl
                    key={p.key}
                    def={p}
                    value={fx.params[p.key]}
                    onNumber={() => {}}
                    onValue={(v, merge) => patchClips(ids, (c) => setEffectParam(c, fx.id, p.key, v), merge)}
                    numericRow={(d) => (
                      <NumericRow
                        clips={[clip]}
                        path={fxPath(fx.id, d.key)}
                        label={d.label}
                        min={d.type === 'angle' ? -360 : d.min}
                        max={d.type === 'angle' ? 360 : d.max}
                        step={d.type === 'angle' ? 1 : (d.step ?? 0.01)}
                        precision={
                          d.type === 'angle' || (d.type === 'float' && (d.step ?? 0.01) >= 1) ? 0 : 2
                        }
                        suffix={d.type === 'angle' ? '°' : d.unit}
                        defaultValue={d.default}
                        slider
                        origin={d.type === 'angle' || d.min < 0 ? 0 : undefined}
                      />
                    )}
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </Section>
  );
}

// ────────────────────────────────────────────────────────────────── text ──

const fontOption = (f: FontChoice): SelectOption<string> => ({
  value: f.family,
  label: f.label,
  group: f.category,
  style: { fontFamily: `"${f.family}"` },
});
const FONT_OPTIONS = FONTS.map(fontOption);
const FONT_SEARCH: OptionSearch<string> = {
  label: 'Search fonts',
  find: (query) => find(FONTS, query, asFont).map(fontOption),
  none: (query) => noMatch('fonts', query),
};

function TextSection({ clip }: { clip: Clip }) {
  const t = clip.text!;
  const session = useSession();
  const shape = () => frameOf(session.store.root());
  const seq = useLiveSelect((p) => p.seq);
  const ids = [clip.id];
  const set = (parts: Parts<TextProps>, merge = false) =>
    patchClips(ids, (c) => ({ text: withParts(c.text ?? DEFAULT_TEXT, parts) }), merge);
  const font = fontByFamily(t.font) ?? FONTS[0];
  const num = (
    label: ReactNode,
    value: number,
    apply: (v: number) => Parts<TextProps>,
    min: number,
    max: number,
    opts: { scale?: number; suffix?: string; precision?: number; def?: number } = {},
  ) => (
    <Row label={label}>
      <Slider
        value={value}
        min={min}
        max={max}
        onChange={(v) => set(apply(v), true)}
        onStart={beginGesture}
        defaultValue={opts.def}
        valueText={(v) => spokenValue(v, { precision: 2, ...opts })}
      />
      <NumberField
        value={value}
        onChange={(v) => set(apply(v), true)}
        onStart={beginGesture}
        min={min}
        max={max}
        step={(max - min) / 300}
        scale={opts.scale ?? 1}
        precision={opts.precision ?? 2}
        suffix={opts.suffix}
        defaultValue={opts.def}
      />
    </Row>
  );
  return (
    <>
      <Section id="text" title="Text">
        <TextField
          value={t.content}
          onChange={(content) =>
            patchClips(
              ids,
              (c) => (c.text ? { text: { ...c.text, ...typed(c, content, shape()) } } : {}),
              true,
            )
          }
          onFocus={beginGesture}
          multiline
          rows={3}
          ariaLabel="Text content"
          placeholder="Type something"
          onLost={() => whyTitleWent(clip.id, seq)}
        />
        <Row label="Font">
          <Select
            value={font.family}
            options={FONT_OPTIONS}
            search={FONT_SEARCH}
            onChange={(family) => {
              const next = fontByFamily(family)!;
              const nearest = (a: number, b: number) =>
                Math.abs(b - t.weight) < Math.abs(a - t.weight) ? b : a;
              set({
                font: family,
                ...(!next.weights.includes(t.weight) && { weight: next.weights.reduce(nearest) }),
              });
            }}
          />
        </Row>
        <Row label="Weight">
          <Select
            value={t.weight}
            options={font.weights.map((w) => ({ value: w, label: WEIGHT_NAMES[w] ?? String(w) }))}
            onChange={(weight) => set({ weight })}
          />
          <IconButton label="Italic" active={t.italic} onClick={() => set({ italic: !t.italic })}>
            <Italic />
          </IconButton>
          <IconButton label="Uppercase" active={t.uppercase} onClick={() => set({ uppercase: !t.uppercase })}>
            <CaseUpper />
          </IconButton>
        </Row>
        {num('Size', t.size, (size) => ({ size }), 0.01, 0.5, {
          scale: 1000,
          precision: 0,
          def: DEFAULT_TEXT.size,
        })}
        <Row label="Align">
          <Segmented
            value={t.align}
            options={[
              { value: 'left', icon: <AlignLeft />, tip: 'Align left' },
              { value: 'center', icon: <AlignCenter />, tip: 'Align centre' },
              { value: 'right', icon: <AlignRight />, tip: 'Align right' },
            ]}
            onChange={(align) => set({ align })}
          />
        </Row>
        <Row label="Colour">
          <ColorField
            value={t.color.slice(0, 7)}
            onChange={(color) => set({ color }, true)}
            onStart={beginGesture}
          />
        </Row>
        {num('Line height', t.lineHeight, (lineHeight) => ({ lineHeight }), 0.7, 2.5, {
          def: DEFAULT_TEXT.lineHeight,
        })}
        {num('Tracking', t.letterSpacing, (letterSpacing) => ({ letterSpacing }), -0.1, 0.6, {
          scale: 100,
          precision: 0,
          def: 0,
        })}
        <Row label="Wrap width">
          <Switch
            checked={t.boxWidth !== null}
            onChange={(on) => set({ boxWidth: on ? 0.8 : null })}
            label="Wrap text"
          />
          {t.boxWidth !== null && (
            <NumberField
              value={t.boxWidth}
              onChange={(boxWidth) => set({ boxWidth }, true)}
              onStart={beginGesture}
              min={0.05}
              max={1}
              step={0.002}
              scale={100}
              precision={0}
              suffix="%"
            />
          )}
        </Row>
        <Row label="Grow upwards">
          <Switch
            checked={t.grow === 'up'}
            onChange={(up) => patchClips(ids, (c) => regrow(c, up ? 'up' : 'middle', shape()))}
            label="Grow upwards"
            hint="More lines push the text up. Its lower edge stays where it is."
          />
        </Row>
      </Section>
      <Section id="text-style" title="Text style" defaultCollapsed>
        <Row label="Gradient">
          <Switch
            checked={t.gradient.enabled}
            onChange={(enabled) => set({ gradient: { enabled } })}
            label="Gradient fill"
          />
        </Row>
        {t.gradient.enabled && (
          <div className="subrows">
            <Row label={part('Gradient', 'From')}>
              <ColorField
                value={t.gradient.from}
                onChange={(from) => set({ gradient: { from } }, true)}
                onStart={beginGesture}
              />
            </Row>
            <Row label={part('Gradient', 'To')}>
              <ColorField
                value={t.gradient.to}
                onChange={(to) => set({ gradient: { to } }, true)}
                onStart={beginGesture}
              />
            </Row>
            {num(part('Gradient', 'Angle'), t.gradient.angle, (angle) => ({ gradient: { angle } }), 0, 360, {
              precision: 0,
              suffix: '°',
            })}
          </div>
        )}
        <Row label="Outline">
          <Switch
            checked={t.stroke.enabled}
            onChange={(enabled) => set({ stroke: { enabled } })}
            label="Outline"
          />
        </Row>
        {t.stroke.enabled && (
          <div className="subrows">
            <Row label={part('Outline', 'Colour')}>
              <ColorField
                value={t.stroke.color}
                onChange={(color) => set({ stroke: { color } }, true)}
                onStart={beginGesture}
              />
            </Row>
            {num(part('Outline', 'Width'), t.stroke.width, (width) => ({ stroke: { width } }), 0, 0.3, {
              scale: 100,
              precision: 1,
            })}
          </div>
        )}
        <Row label="Shadow">
          <Switch
            checked={t.shadow.enabled}
            onChange={(enabled) => set({ shadow: { enabled } })}
            label="Shadow"
          />
        </Row>
        {t.shadow.enabled && (
          <div className="subrows">
            <Row label={part('Shadow', 'Colour')}>
              <ColorField
                value={t.shadow.color}
                onChange={(color) => set({ shadow: { color } }, true)}
                onStart={beginGesture}
              />
            </Row>
            {num(part('Shadow', 'Opacity'), t.shadow.opacity, (opacity) => ({ shadow: { opacity } }), 0, 1, {
              scale: 100,
              precision: 0,
              suffix: '%',
            })}
            {num(part('Shadow', 'Blur'), t.shadow.blur, (blur) => ({ shadow: { blur } }), 0, 1, {
              scale: 100,
              precision: 0,
            })}
            {num(part('Shadow', 'Offset X'), t.shadow.x, (x) => ({ shadow: { x } }), -0.5, 0.5, {
              scale: 100,
              precision: 0,
            })}
            {num(part('Shadow', 'Offset Y'), t.shadow.y, (y) => ({ shadow: { y } }), -0.5, 0.5, {
              scale: 100,
              precision: 0,
            })}
          </div>
        )}
        <Row label="Background">
          <Switch
            checked={t.bg.enabled}
            onChange={(enabled) => set({ bg: { enabled } })}
            label="Background box"
          />
        </Row>
        {t.bg.enabled && (
          <div className="subrows">
            <Row label={part('Background', 'Colour')}>
              <ColorField
                value={t.bg.color}
                onChange={(color) => set({ bg: { color } }, true)}
                onStart={beginGesture}
              />
            </Row>
            {num(part('Background', 'Opacity'), t.bg.opacity, (opacity) => ({ bg: { opacity } }), 0, 1, {
              scale: 100,
              precision: 0,
              suffix: '%',
            })}
            {num(part('Background', 'Padding X'), t.bg.padX, (padX) => ({ bg: { padX } }), 0, 2, {
              scale: 100,
              precision: 0,
            })}
            {num(part('Background', 'Padding Y'), t.bg.padY, (padY) => ({ bg: { padY } }), 0, 2, {
              scale: 100,
              precision: 0,
            })}
            {num(part('Background', 'Corners'), t.bg.radius, (radius) => ({ bg: { radius } }), 0, 1.5, {
              scale: 100,
              precision: 0,
            })}
          </div>
        )}
      </Section>
      <Section id="text-anim" title="Animation">
        <Row label="In">
          <Select
            value={t.animIn.type}
            options={TEXT_ANIMATIONS.map((a) => ({ value: a.id, label: a.name }))}
            onChange={(type) => set({ animIn: { type } })}
          />
          <NumberField
            value={t.animIn.duration}
            onChange={(d) => set({ animIn: { duration: Math.round(d) } }, true)}
            ariaLabel="In, length"
            onStart={beginGesture}
            min={1}
            max={clip.duration}
            step={0.25}
            precision={0}
            suffix="f"
          />
        </Row>
        <Row label="Out">
          <Select
            value={t.animOut.type}
            options={TEXT_ANIMATIONS.map((a) => ({ value: a.id, label: a.name }))}
            onChange={(type) => set({ animOut: { type } })}
          />
          <NumberField
            value={t.animOut.duration}
            onChange={(d) => set({ animOut: { duration: Math.round(d) } }, true)}
            ariaLabel="Out, length"
            onStart={beginGesture}
            min={1}
            max={clip.duration}
            step={0.25}
            precision={0}
            suffix="f"
          />
        </Row>
      </Section>
    </>
  );
}

const WEIGHT_NAMES: Record<number, string> = {
  300: 'Light',
  400: 'Regular',
  500: 'Medium',
  600: 'Semibold',
  700: 'Bold',
  800: 'Extrabold',
  900: 'Black',
};

function ShapeSection({ clip }: { clip: Clip }) {
  const sh = clip.shape!;
  const ids = [clip.id];
  const set = (parts: Parts<ShapeProps>, merge = false) =>
    patchClips(ids, (c) => ({ shape: withParts(c.shape ?? DEFAULT_SHAPE, parts) }), merge);
  const open = sh.kind === 'line' || sh.kind === 'arrow';
  const num = (
    label: string,
    key: 'w' | 'h' | 'strokeWidth' | 'radius' | 'sides',
    min: number,
    max: number,
    scale = 100,
    precision = 0,
  ) => (
    <Row label={label}>
      <Slider
        value={sh[key]}
        min={min}
        max={max}
        onChange={(v) => set({ [key]: key === 'sides' ? Math.round(v) : v }, true)}
        onStart={beginGesture}
        valueText={(v) => spokenValue(v, { scale, precision })}
      />
      <NumberField
        value={sh[key]}
        onChange={(v) => set({ [key]: key === 'sides' ? Math.round(v) : v }, true)}
        onStart={beginGesture}
        min={min}
        max={max}
        step={(max - min) / 300}
        scale={scale}
        precision={precision}
      />
    </Row>
  );
  return (
    <Section id="shape" title="Shape">
      <Row label="Type">
        <Select
          value={sh.kind}
          options={[
            { value: 'rect', label: 'Rectangle' },
            { value: 'ellipse', label: 'Ellipse' },
            { value: 'triangle', label: 'Triangle' },
            { value: 'star', label: 'Star' },
            { value: 'polygon', label: 'Polygon' },
            { value: 'line', label: 'Line' },
            { value: 'arrow', label: 'Arrow' },
          ]}
          onChange={(kind) => set({ kind })}
        />
      </Row>
      {num('Width', 'w', 0.01, 1.5)}
      {num('Height', 'h', 0.01, 1.5)}
      {!open && (
        <>
          <Row label="Fill">
            <Switch checked={sh.fillEnabled} onChange={(fillEnabled) => set({ fillEnabled })} label="Fill" />
            {sh.fillEnabled && !sh.gradient.enabled && (
              <ColorField value={sh.fill} onChange={(fill) => set({ fill }, true)} onStart={beginGesture} />
            )}
          </Row>
          <Row label="Gradient">
            <Switch
              checked={sh.gradient.enabled}
              onChange={(enabled) => set({ gradient: { enabled } })}
              label="Gradient fill"
            />
          </Row>
          {sh.gradient.enabled && (
            <div className="subrows">
              <Row label={part('Gradient', 'From')}>
                <ColorField
                  value={sh.gradient.from}
                  onChange={(from) => set({ gradient: { from } }, true)}
                  onStart={beginGesture}
                />
              </Row>
              <Row label={part('Gradient', 'To')}>
                <ColorField
                  value={sh.gradient.to}
                  onChange={(to) => set({ gradient: { to } }, true)}
                  onStart={beginGesture}
                />
              </Row>
            </div>
          )}
        </>
      )}
      <Row label="Stroke">
        <ColorField value={sh.stroke} onChange={(stroke) => set({ stroke }, true)} onStart={beginGesture} />
      </Row>
      {num('Stroke width', 'strokeWidth', 0, 0.08, 1000, 0)}
      {sh.kind === 'rect' && num('Corners', 'radius', 0, 1)}
      {(sh.kind === 'star' || sh.kind === 'polygon') && num('Points', 'sides', 3, 16, 1, 0)}
    </Section>
  );
}

function SolidSection({ clip }: { clip: Clip }) {
  const sh = clip.shape ?? DEFAULT_SHAPE;
  const ids = [clip.id];
  const set = (parts: Parts<ShapeProps>, merge = false) =>
    patchClips(ids, (c) => ({ shape: withParts(c.shape ?? DEFAULT_SHAPE, parts) }), merge);
  return (
    <Section id="solid" title="Solid">
      <Row label="Colour">
        <ColorField value={sh.fill} onChange={(fill) => set({ fill }, true)} onStart={beginGesture} />
      </Row>
      <Row label="Gradient">
        <Switch
          checked={sh.gradient.enabled}
          onChange={(enabled) => set({ gradient: { enabled } })}
          label="Gradient"
        />
      </Row>
      {sh.gradient.enabled && (
        <div className="subrows">
          <Row label={part('Gradient', 'From')}>
            <ColorField
              value={sh.gradient.from}
              onChange={(from) => set({ gradient: { from } }, true)}
              onStart={beginGesture}
            />
          </Row>
          <Row label={part('Gradient', 'To')}>
            <ColorField
              value={sh.gradient.to}
              onChange={(to) => set({ gradient: { to } }, true)}
              onStart={beginGesture}
            />
          </Row>
          <Row label={part('Gradient', 'Angle')}>
            <Slider
              value={sh.gradient.angle}
              min={0}
              max={360}
              onChange={(angle) => set({ gradient: { angle } }, true)}
              onStart={beginGesture}
              valueText={(v) => spokenValue(v, { suffix: '°' })}
            />
          </Row>
        </div>
      )}
    </Section>
  );
}

// ──────────────────────────────────────────────────────────── transition ──

const TOO_LITTLE = [
  'the clip before the cut has too little of its file left.',
  'the clip after the cut has too little of its file before it.',
  'neither clip has enough of its file beyond the cut.',
];

function TransitionInspector({
  settings,
  clip,
  side,
}: {
  settings: ProjectSettings;
  clip: Clip;
  side: 'in' | 'out';
}) {
  const t = side === 'in' ? clip.transIn : clip.transOut;
  // How long it may be depends on the clip beside it, which is not otherwise shown here.
  const max = useLiveSelect((p) => (p.clips[clip.id] ? maxTransitionDuration(p, p.clips[clip.id], side) : 1));
  // The sides of the cut that have too little of their file beyond it: a number that says which.
  const short = useLiveSelect((p) => {
    const still = side === 'in' && p.clips[clip.id] ? transitionRepeats(p, p.clips[clip.id]) : null;
    return still ? (still.tail ? 1 : 0) + (still.head ? 2 : 0) : 0;
  });
  if (!t) {
    return <div className="insp__empty insp__project">This transition was removed.</div>;
  }
  const def = getTransitionDef(t.type);
  const fps = settings.fpsNum / settings.fpsDen;
  const field = side === 'in' ? 'transIn' : 'transOut';
  /** What the settings of a transition mean hangs on its type: they are set on the one shown, or not at all. */
  const set = (parts: Parts<Transition>, merge = false) =>
    patchClips(
      [clip.id],
      ({ [field]: now }) => (now?.type === t.type ? { [field]: withParts(now, parts) } : {}),
      merge,
    );
  return (
    <div className="rows">
      <Section id="transition" title={def?.name ?? t.type}>
        <Row label="Type">
          <Select
            value={t.type}
            options={TRANSITIONS.map((x) => ({
              value: x.id,
              label: x.name,
              group: TRANSITION_CATEGORIES.find((c) => c.id === x.category)?.label,
            }))}
            onChange={(type) => {
              const nd = getTransitionDef(type);
              const params: Transition['params'] = {};
              for (const p of nd?.params ?? [])
                params[p.key] = Array.isArray(p.default) ? [...p.default] : p.default;
              patchClips([clip.id], ({ [field]: now }) =>
                now ? { [field]: { type, duration: now.duration, params } } : {},
              );
            }}
          />
        </Row>
        <Row label="Duration">
          <Slider
            value={t.duration}
            min={1}
            max={max}
            step={1}
            onChange={(d) => setTransitionLength(clip, side, d)}
            onStart={beginGesture}
            valueText={(frames) => spokenValue(frames / fps, { precision: 2, suffix: 's' })}
          />
          <NumberField
            value={t.duration / fps}
            onChange={(s) => setTransitionLength(clip, side, s * fps)}
            onStart={beginGesture}
            min={1 / fps}
            max={max / fps}
            step={0.02}
            precision={2}
            suffix="s"
          />
        </Row>
        {def?.params.map((p) => (
          <ParamControl
            key={p.key}
            def={p}
            value={t.params[p.key]}
            onNumber={(v) => set({ params: { [p.key]: v } }, true)}
            onValue={(v, merge) => set({ params: { [p.key]: v } }, merge)}
          />
        ))}
        <Button variant="danger" icon={<Trash2 />} onClick={() => removeAndShow(clip, side)}>
          Remove transition
        </Button>
      </Section>
      <TogetherHint clip={clip} side={side} />
      {short > 0 && (
        <p className="form__hint insp__hint" data-repeats>
          Repeats frames where it is hatched: {TOO_LITTLE[short - 1]} Trim{' '}
          {short === 3 ? 'both clips' : 'that clip'} at the cut to make room.
        </p>
      )}
      <p className="form__hint insp__hint">
        {def?.description} Drag the transition’s edge in the timeline to change its length.
      </p>
    </div>
  );
}

function stripKeys(c: Clip, paths: string[]): Clip['keyframes'] {
  const out: Clip['keyframes'] = {};
  for (const [k, v] of Object.entries(c.keyframes)) if (!paths.includes(k)) out[k] = v;
  return out;
}
