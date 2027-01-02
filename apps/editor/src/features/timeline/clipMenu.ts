/**
 * The menus of the timeline's lanes: the one of a clip, and the one of the empty room on a track.
 *
 * The clip menu is as long as a menu may be to stay in a small window: at most nineteen rows, and
 * eighteen where a finger has `Select several` on top of them (`Selecting.tsx`). What belongs together and
 * is not wanted every minute is a step away, in the menu of its own that an entry leads to. An entry that
 * comes in later goes into one of those (`e2e/menus.spec.ts` counts the rows).
 */
import {
  clipColor,
  isCompound,
  LABEL_COLORS,
  missesSound,
  overlappingClips,
  RAMP_SHAPE_NAMES,
  rippleCloseGap,
  separateClips,
  sequenceOf,
  shapeOf,
  withLinked,
  type Clip,
  type ID,
  type Project,
  type RampShape,
} from '@tandem/core';
import { currentSession } from '../../session/hooks';
import { ARRANGED_NAMES, picturesNow, waysFor, whyNotNow } from '../../state/arranging';
import { partsInWords } from '../../state/attributes';
import { isSong } from '../../state/beats';
import { beatEntry, cutEntries, markEntry, mayCutToBeat, whyNoCutToBeat } from '../../state/beatCommands';
import { whyTapping } from '../../state/captionBar';
import { isCaption, whyNoCheck } from '../../state/captionCommands';
import { clearVoiceAt } from '../../state/clearVoice';
import { cmd, frame, LOCKED_TRACK } from '../../state/commands';
import { crossfadeTargets } from '../../state/crossfades';
import { duckEntry, soundTracksOf } from '../../state/ducking';
import { startFollow, whyNoFollow } from '../../state/followCommands';
import { hideHere } from '../../state/hideCommands';
import { driftOf } from '../../state/inSync';
import { mayLineUp, soundsOf, whyNoLineUp, whyNoPauses } from '../../state/hearCommands';
import { canLineUp } from '../../state/lineUpSound';
import { commit } from '../../state/props';
import { arrangeSelected, startZoom, zoomBack } from '../../state/seeCommands';
import { onlyCompound } from '../../state/sequences';
import { FIT_NAMES } from '../../state/shape';
import { shortcutOf } from '../../state/shortcuts';
import { lockedNotice } from '../../state/textCaptions';
import { ATTRIBUTE_PARTS, takesPartners, useUI } from '../../state/ui';
import {
  ATTRIBUTES_FIRST,
  NO_GAP,
  NOTHING_COPIED,
  TITLE_FIRST,
  TOUCHES_NO_SOUND,
  TWO_CLIPS_FIRST,
} from '../../state/why';
import { isAt, NOT_ON_THIS, NOT_ZOOMED } from '../../state/zoomFrame';
import { nextZoom } from '../../state/zooms';
import { wordEntries } from './captionMenu';
import type { MenuEntry } from '../../ui/core';
import { isPhone } from '../share/device';
import { editEntry } from './access';
import type { Lane } from './layout';
import { renameCompound } from './renameCompound';

const LABEL_NAMES = [
  'Blue',
  'Violet',
  'Pink',
  'Red',
  'Orange',
  'Amber',
  'Lime',
  'Emerald',
  'Teal',
  'Cyan',
  'Slate',
];

/** The speeds the menu offers. Any other one is set in the inspector. */
const SPEEDS = [0.25, 0.5, 1, 2, 4];

type Edit = ReturnType<typeof editEntry>;

/** What is copied from a clip and put on others. What has been copied is read when it is opened. */
function attributes(c: Clip, edit: Edit): MenuEntry[] {
  const { attributes: copied, pasteParts: chosen } = useUI.getState();
  const all = ATTRIBUTE_PARTS.every((part) => chosen.includes(part));
  const look = !copied?.look && ATTRIBUTES_FIRST;
  return [
    { label: 'Copy attributes', keys: shortcutOf('copy-attrs'), onSelect: () => cmd.copyAttributes() },
    'separator',
    { heading: 'Paste attributes' },
    edit({
      label: all ? 'Everything' : partsInWords(chosen),
      keys: shortcutOf('paste-attrs'),
      off: !copied && ATTRIBUTES_FIRST,
      onSelect: () => cmd.pasteAttributes(),
    }),
    !all &&
      edit({
        label: 'Everything',
        off: !copied && ATTRIBUTES_FIRST,
        onSelect: () => cmd.pasteAttributes(ATTRIBUTE_PARTS),
      }),
    edit({
      label: 'Choose which…',
      keys: shortcutOf('choose-attrs'),
      off: !copied && ATTRIBUTES_FIRST,
      onSelect: cmd.chooseAttributes,
    }),
    'separator',
    c.type === 'text' &&
      edit({
        label: 'Text style only',
        off: !copied?.look?.text && TITLE_FIRST,
        onSelect: () => cmd.pasteAttributes(['text']),
      }),
    edit({ label: 'Grade only', off: look, onSelect: () => cmd.pasteAttributes(['grade']) }),
    edit({ label: 'Look only', off: look, onSelect: () => cmd.pasteAttributes(['look', 'keyframes']) }),
    edit({
      label: 'Effects only',
      off: look,
      onSelect: () => cmd.pasteAttributes(['effects', 'keyframes']),
    }),
    edit({
      label: 'Transform only',
      off: look,
      onSelect: () => cmd.pasteAttributes(['transform', 'keyframes']),
    }),
    c.type === 'audio' &&
      edit({
        label: 'Volume, pan and fades only',
        off: !copied?.sound && ATTRIBUTES_FIRST,
        onSelect: () => cmd.pasteAttributes(['sound', 'keyframes']),
      }),
  ];
}

/**
 * How fast the clip plays, and which way. The speed it has is the marked one, and at any other than
 * those that stand here none is. The same holds for the ramp: one that was shaped by hand is none of
 * the ready-made ones. The sound of a compound clip has no speed but the normal one: all there is to
 * offer on it is the way back there.
 */
function speed(c: Clip): MenuEntry[] {
  const back: MenuEntry[] = [
    {
      label: '100%',
      radio: true,
      checked: c.speed === 1 && !c.ramp,
      onSelect: () => cmd.setSpeed(1),
    },
    { label: 'Reverse', checked: c.reverse, onSelect: () => cmd.setReverse(!c.reverse) },
  ];
  if (isCompound(c) && c.type === 'audio') return back;
  const shape = c.ramp ? shapeOf(c.ramp, c.reverse) : null;
  return [
    ...SPEEDS.map((x) => ({
      label: `${x * 100}%`,
      radio: true,
      checked: c.speed === x && !c.ramp,
      onSelect: () => cmd.setSpeed(x),
    })),
    { heading: 'Ramp' },
    { label: 'None', radio: true, checked: !c.ramp, onSelect: () => cmd.setRamp('none') },
    ...(Object.keys(RAMP_SHAPE_NAMES) as RampShape[]).map((name) => ({
      label: RAMP_SHAPE_NAMES[name],
      radio: true,
      checked: shape === name,
      onSelect: () => cmd.setRamp(name),
    })),
    // The point is this clip's, whatever else is selected with it.
    { label: 'Add point at playhead', onSelect: () => void cmd.addRampPoint(c.id) },
    'separator',
    // Turning a clip round is not a change of speed: it leaves a ramp, and every length, alone.
    { label: 'Reverse', checked: c.reverse, onSelect: () => cmd.setReverse(!c.reverse) },
    c.type === 'audio' && {
      label: 'Keep pitch',
      checked: c.keepPitch === true,
      onSelect: () => cmd.setKeepPitch(c.keepPitch !== true),
    },
    c.type === 'video' && {
      label: 'Freeze frame at playhead',
      keys: shortcutOf('freeze-frame'),
      onSelect: cmd.freezeFrame,
    },
  ];
}

/**
 * How the picture lies in the film: how it fits, and what is done to it from there. What comes in later
 * about the picture of a clip goes in here.
 */
function pictureIn(p: Project, c: Clip, selection: readonly ID[]): MenuEntry[] {
  // It is about this clip, and about the frame that is on show.
  const at = frame();
  const elsewhere = !isAt(c, at) && NOT_ON_THIS;
  const locked = p.tracks[c.trackId]?.locked && LOCKED_TRACK;
  // Several are arranged together, and the rest is about the one that was asked.
  const pictures = picturesNow(p, [...new Set([c.id, ...selection])], at);
  return [
    { heading: 'Fit' },
    ...FIT_NAMES.map(({ value, label }) => ({
      label,
      radio: true,
      checked: c.fit === value,
      onSelect: () => cmd.fitSelected(value),
    })),
    'separator',
    {
      label: 'Zoom in…',
      wide: true,
      off: locked || elsewhere || whyTapping(),
      onSelect: () => startZoom(c.id),
    },
    {
      label: 'Zoom back',
      off: locked || elsewhere || whyTapping() || (nextZoom(p, c.id, at) === 'in' && NOT_ZOOMED),
      onSelect: () => zoomBack(c.id),
    },
    { label: 'Slow move…', onSelect: () => cmd.showRow('slow') },
    { label: 'Mask…', onSelect: () => cmd.showRow('mask') },
    { label: 'Hide an area', wide: true, off: locked, onSelect: () => hideHere(c.id) },
    'separator',
    { heading: 'Arrange' },
    ...waysFor(pictures.ids.length).map((how) => ({
      label: ARRANGED_NAMES[how],
      off: whyNotNow(p, pictures, how),
      onSelect: () => arrangeSelected(how),
    })),
  ];
}

/**
 * What is done to a sound, also from the picture it is linked to: what goes by what is said in it, how
 * loud it is, and whether it goes down for a voice, on the tracks of all selected sounds.
 */
function sound(p: Project, c: Clip, selection: readonly ID[], edit: Edit): MenuEntry[] {
  const sounds = [...new Set([c.id, ...selection])];
  const session = currentSession();
  const voice = session && clearVoiceAt(session, sounds);
  const music = soundTracksOf(p, [...soundsOf(p, [c.id]), ...selection]);
  const duck = music.map((track) => duckEntry(p, track, session?.speech));
  // Loudness is measured of the selected sounds, and those of a picture are only among them when
  // linked clips are selected together.
  const measured = c.type === 'audio' ? !isCompound(c) : !isCompound(c) && takesPartners();
  return [
    edit({
      label: 'Remove pauses…',
      off: whyNoPauses(p, sounds),
      onSelect: () => cmd.removePauses({ clips: soundsOf(p, sounds) }),
    }),
    voice &&
      edit({
        label: 'Clear voice',
        checked: voice.clips.length > 0 && voice.clips.every((id) => p.clips[id].clearVoice > 0),
        off: voice.refused,
        onSelect: () => cmd.toggleClearVoice(sounds),
      }),
    session &&
      mayLineUp(p, sounds) &&
      edit({
        label: 'Line up by sound',
        off: whyNoLineUp(session, sounds),
        onSelect: () => void cmd.lineUp(sounds),
      }),
    'separator',
    measured && {
      label: 'Normalise loudness (−14 LUFS)',
      onSelect: () => void cmd.normalizeLoudness(-14),
    },
    duck.length > 0 && {
      label: duck[0].label,
      checked: duck.every(({ on }) => on),
      onSelect: () => cmd.toggleDucking(music),
    },
    // For the sound of a camera and for a voice this is far off. A song has it in the menu itself.
    session && c.type === 'audio' && !c.freeze && !isSong(p, c) && markEntry(c),
  ];
}

function compoundClip(p: Project, c: Clip): MenuEntry[] {
  return [
    c.seqId != null &&
      !!sequenceOf(p, c.seqId) && { label: 'Rename…', onSelect: () => renameCompound(c.seqId!) },
    missesSound(p, c) && { label: 'Add its sound', onSelect: () => cmd.addCompoundSound(c.id) },
    { label: 'Make independent copy', onSelect: () => cmd.makeIndependent(c.id) },
    { label: 'Take apart', keys: shortcutOf('take-apart'), onSelect: () => void cmd.takeApart(c.id) },
    'separator',
    { label: 'Make compound clip', keys: shortcutOf('make-compound'), onSelect: cmd.makeCompound },
  ];
}

function find(p: Project, c: Clip, why: string | null): MenuEntry[] {
  const file = !!c.assetId && !!p.assets[c.assetId];
  return [
    file && { label: 'Match frame', keys: shortcutOf('match-frame'), onSelect: () => cmd.matchFrame(c.id) },
    file && { label: 'Show in the library', onSelect: () => cmd.revealInPool(c.id) },
    'separator',
    { label: 'Mark clip', keys: shortcutOf('mark-clip'), onSelect: () => cmd.markClip() },
    { label: 'Go to in', keys: shortcutOf('go-in'), onSelect: () => cmd.goToRange('in') },
    { label: 'Go to out', keys: shortcutOf('go-out'), onSelect: () => cmd.goToRange('out') },
    'separator',
    ...(why ? [{ label: 'Label', off: why }] : [{ heading: 'Label' }, ...labels(c)]),
  ];
}

/** The colours a clip can be marked with. */
function labels(c: Clip): MenuEntry[] {
  // The colour the clip has without a label.
  const plain = clipColor({ ...c, label: null });
  return [
    {
      swatches: LABEL_COLORS.map((color, i) => ({
        color,
        label: color === plain ? `${LABEL_NAMES[i]} (default)` : LABEL_NAMES[i],
        checked: clipColor(c) === color,
        onSelect: () => cmd.updateSelected({ label: color === plain ? null : color }),
      })),
    },
  ];
}

/**
 * The menu of the clip `id`. What changes the project cannot be chosen by someone who may not edit,
 * for whom `why` says it; copying, and finding the clip's file or its place, is for anyone.
 */
export function clipMenu(p: Project, id: ID, why: string | null): MenuEntry[] {
  const c = p.clips[id];
  if (!c) return [];
  const ui = useUI.getState();
  const selection = ui.selection.includes(id) ? ui.selection : [id];
  const edit = editEntry(why);
  const picture = c.type !== 'audio';
  // What is done to a compound clip as such is done to one: the clip and its other half, when
  // they are all that is selected.
  const compound = onlyCompound(p, selection);
  const timed = (c.type === 'video' || c.type === 'audio') && !c.freeze;
  const bound = isCompound(c) && !picture;
  const drift = driftOf(p, c);
  const shots = new Set(selection.map((other) => p.clips[other]?.linkId));
  // The clip that was asked goes to the other one; with several shots selected it is all of their sounds.
  const half = shots.size > 1 ? undefined : id;
  // Cameras whose sound is in no clip of its own can be lined up by it all the same.
  const session = currentSession();
  const lines = !!session && c.type !== 'text' && mayLineUp(p, selection) && !canLineUp(session, selection);
  // Two people placed it and another one at one moment. Then that is what its menu is for.
  const apart = overlappingClips(p).has(id);
  const unlink: MenuEntry = { label: 'Unlink', keys: 'mod+shift+g', onSelect: cmd.unlink };
  const make: MenuEntry = {
    label: 'Make compound clip',
    keys: shortcutOf('make-compound'),
    onSelect: cmd.makeCompound,
  };
  return [
    edit({ label: 'Cut', keys: 'mod+x', onSelect: cmd.cut }),
    { label: 'Copy', keys: 'mod+c', onSelect: cmd.copy },
    edit({ label: 'Paste', keys: 'mod+v', off: !ui.clipboard.length && NOTHING_COPIED, onSelect: cmd.paste }),
    edit({ label: 'Duplicate', keys: 'mod+d', onSelect: cmd.duplicate }),
    edit({ label: 'Attributes', items: () => attributes(c, edit) }),
    'separator',
    edit({ label: 'Split at playhead', keys: 'mod+b', onSelect: cmd.split }),
    edit({
      label: 'Extend edit to playhead',
      keys: shortcutOf('extend-edit'),
      wide: true,
      onSelect: cmd.extendEdit,
    }),
    edit({ label: 'Delete', keys: 'delete', onSelect: () => cmd.delete(false) }),
    edit({ label: 'Ripple delete', keys: 'shift+delete', onSelect: () => cmd.delete(true) }),
    'separator',
    // Going in changes nothing, so anyone can.
    compound && { label: 'Open', keys: 'enter', onSelect: () => cmd.openCompound(compound.id) },
    c.type === 'text' && edit({ label: 'Edit text', keys: 'enter', onSelect: () => cmd.editText(c.id) }),
    c.type === 'text' && edit({ label: 'Words', items: () => wordEntries(p, c, selection) }),
    // A caption belongs to what is said, and stays at the foot of the picture.
    (c.type === 'text' || c.type === 'shape' || c.type === 'solid') &&
      !isCaption(p, c) &&
      edit({
        label: 'Follow something…',
        off: whyNoFollow(p, c.id, frame()),
        onSelect: () => startFollow(c.id),
      }),
    timed &&
      (!bound || c.speed !== 1 || !!c.ramp || c.reverse) &&
      edit({ label: 'Speed', items: () => speed(c) }),
    // What a compound clip shows has the size of the frame: it fits in every way there is. What else
    // there is for its picture stands in the inspector, as its menu has no row to spare.
    (c.type === 'video' || c.type === 'image') &&
      !isCompound(c) &&
      edit({ label: 'Picture', items: () => pictureIn(p, c, selection) }),
    (soundsOf(p, [c.id]).length > 0 || lines) &&
      edit({ label: 'Sound', items: () => sound(p, c, selection, edit) }),
    picture &&
      edit({
        label: 'Add default transition',
        keys: shortcutOf('default-transition'),
        onSelect: cmd.addDefaultTransition,
      }),
    // For the selected sounds alone, whatever is linked to them: the key goes by the pictures when
    // there are any among what is selected.
    !picture &&
      !c.transIn &&
      edit({
        label: 'Add crossfade',
        keys: selection.some((other) => p.clips[other] && p.clips[other].type !== 'audio')
          ? undefined
          : shortcutOf('default-transition'),
        // One on a locked track says so itself when it is asked.
        off: !p.tracks[c.trackId]?.locked && !crossfadeTargets(p, selection, 0).length && TOUCHES_NO_SOUND,
        onSelect: () => cmd.addCrossfade(),
      }),
    !picture &&
      !!c.transIn &&
      edit({ label: 'Remove crossfade', onSelect: () => cmd.removeCrossfades([...selection, id]) }),
    // What goes by the beat is only there for a song, and for pictures with music under them.
    isSong(p, c) && edit(beatEntry(p, c)),
    // A caption belongs to what is said, whatever else is selected with it.
    picture &&
      !apart &&
      !isCaption(p, c) &&
      !!session &&
      mayCutToBeat(session, selection) &&
      edit({
        label: 'Cut to the beat',
        off: whyNoCutToBeat(session, selection),
        items: () => cutEntries(session, selection),
      }),
    isCaption(p, c) &&
      edit({
        label: 'Captions',
        items: [
          {
            label: 'It begins here, at the playhead',
            off: lockedNotice(p, c.trackId),
            onSelect: () => void cmd.captionBegins(c.id),
          },
          {
            label: 'Tap along from this one',
            off: lockedNotice(p, c.trackId),
            onSelect: () => void cmd.tapCaptions(c.id),
          },
          { label: 'Next one to check', off: whyNoCheck(p), onSelect: () => cmd.checkCaption() },
        ],
      }),
    edit(compound ? { label: 'Compound clip', items: () => compoundClip(p, compound) } : make),
    'separator',
    edit({
      label: 'Enabled',
      keys: 'd',
      checked: selection.every((other) => p.clips[other]?.enabled !== false),
      onSelect: cmd.toggleEnabled,
    }),
    // Picture and sound that have come apart are put together again, or let go of each other.
    drift
      ? edit({
          label: 'Out of sync',
          items: [
            { label: 'Move into sync', onSelect: () => cmd.putInSync('move', half) },
            { label: 'Slip into sync', onSelect: () => cmd.putInSync('slip', half) },
            'separator',
            unlink,
          ],
        })
      : edit(
          c.linkId
            ? unlink
            : {
                label: 'Link selected',
                keys: 'mod+g',
                off: selection.length < 2 && TWO_CLIPS_FIRST,
                onSelect: cmd.link,
              },
        ),
    // Only there for a clip that shares frames with another: two people placed them at one moment.
    apart && edit({ label: 'Move to a free track', onSelect: () => commit(separateClips(p, [id])) }),
    // What else there is to find and mark is not for a phone: there the colours stand by themselves.
    isPhone()
      ? edit({ label: 'Label', items: () => labels(c) })
      : { label: 'Find and mark', items: () => find(p, c, why) },
  ];
}

/**
 * Menu for empty lane space: `lane` and `at` are the track and the frame under the pointer. All
 * of it changes the project.
 */
export function laneMenu(p: Project, lane: Lane | null, at: number, why: string | null): MenuEntry[] {
  const edit = editEntry(why);
  const empty = !useUI.getState().clipboard.length && NOTHING_COPIED;
  const locked = lane?.track.locked === true;
  const gap = lane && !locked ? rippleCloseGap(p, lane.track.id, at) : null;
  return [
    edit({ label: 'Paste', keys: 'mod+v', off: empty, onSelect: cmd.paste }),
    edit({ label: 'Paste insert', keys: shortcutOf('paste-insert'), off: empty, onSelect: cmd.pasteInsert }),
    edit({
      label: 'Close gap here',
      // A gap that cannot be closed stays on offer: choosing it says why.
      off: locked ? LOCKED_TRACK : (!gap || (!gap.edits.length && !gap.refused)) && NO_GAP,
      onSelect: () => lane && cmd.closeGap(lane.track.id, at),
    }),
    'separator',
    edit({ label: 'Add title', keys: 't', onSelect: () => cmd.addTitle() }),
    edit({ label: 'Add adjustment layer', onSelect: cmd.addAdjustment }),
    'separator',
    edit({ label: 'Add video track', onSelect: () => cmd.addTrack('video') }),
    edit({ label: 'Add audio track', onSelect: () => cmd.addTrack('audio') }),
  ];
}
