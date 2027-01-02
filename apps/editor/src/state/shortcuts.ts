/** The command catalogue: one list drives keyboard shortcuts, the palette and the cheat sheet. */
import { RAMP_SHAPE_NAMES, type RampShape } from '@tandem/core';
import { openGuide } from '../features/guide/state';
import { currentSession } from '../session/hooks';
import { toast } from '../ui/core';
import { focusedByKeyboard } from '../ui/focus';
import { layerOpen } from '../ui/layers';
import { refuseEdit } from './access';
import { cmd, hasSpeed } from './commands';
import { holdKey } from './held';
import { eventKeys } from './keys';
import { MAKE_COMMANDS } from './makeCommands';
import { SEE_COMMANDS } from './seeCommands';
import { seenRate } from './seen';
import { useUI } from './ui';

/** What people look for a command by besides its title stands in `features/search/words.ts`. */
export interface Command {
  id: string;
  title: string;
  group:
    'Playback' | 'Edit' | 'Timeline' | 'Tools' | 'View' | 'File' | 'Insert' | 'Markers' | 'Picture' | 'Audio';
  /** One or more shortcuts, e.g. `mod+shift+z`. */
  keys?: string[];
  run: () => void;
  /** Its keys are its own only while this says so, and the browser's at any other time. */
  when?: () => boolean;
  /** Fire repeatedly while the key is held. */
  repeat?: boolean;
  /** Its keys work out of a field as well (see `handleKeyFirst`). */
  anywhere?: boolean;
}

export { watchFocus } from '../ui/focus';

const ui = () => useUI.getState();
/** A second in frames of what is seen: the timeline, or the file in the source monitor. */
const fps = () => Math.round(seenRate());

/**
 * Put the keyboard into the title that is selected, as Enter and F2 do. Those keys do nothing
 * where there is no one title to type into; a command that was asked for by name says why it
 * did nothing. A title on a locked track does not stay selected, and should one be asked for all
 * the same, `cmd.editText` refuses it in the words of every edit on a locked track.
 */
function typeIntoTitle(): void {
  const session = currentSession();
  if (!session) return;
  if (!session.canEdit) {
    refuseEdit(session.getMeta());
    return;
  }
  const { selection } = ui();
  const clip = selection.length === 1 ? session.store.get().clips[selection[0]] : undefined;
  if (clip?.type === 'text') cmd.editText(clip.id);
  else toast('Select one title to type into it.', 'info');
}

/** The ready-made speed ramps, by the id each has in the catalogue. */
const RAMP_COMMANDS: [id: string, shape: RampShape][] = [
  ['ramp-up', 'rampUp'],
  ['ramp-down', 'rampDown'],
  ['ramp-montage', 'montage'],
  ['ramp-hero', 'hero'],
  ['ramp-bullet', 'bullet'],
  ['ramp-flash-in', 'flashIn'],
  ['ramp-flash-out', 'flashOut'],
];

/** The shape of the picture, how clips fit into it, and what is done to a clip in the inspector. */
const PICTURE_COMMANDS: Command[] = [
  {
    id: 'frame-vertical',
    title: 'Make the project vertical (9:16)',
    group: 'Picture',
    run: () => cmd.makeShape('vertical'),
  },
  {
    id: 'frame-square',
    title: 'Make the project square (1:1)',
    group: 'Picture',
    run: () => cmd.makeShape('square'),
  },
  {
    id: 'frame-portrait',
    title: 'Make the project a tall 4:5',
    group: 'Picture',
    run: () => cmd.makeShape('portrait'),
  },
  {
    id: 'frame-wide',
    title: 'Make the project wide (16:9)',
    group: 'Picture',
    run: () => cmd.makeShape('wide'),
  },
  {
    id: 'fit-cover',
    title: 'Fill the frame with the selected clips',
    group: 'Picture',
    run: () => cmd.fitSelected('cover'),
  },
  {
    id: 'fit-blur',
    title: 'Put the selected clips on a blurred copy',
    group: 'Picture',
    run: () => cmd.fitSelected('blur'),
  },
  {
    id: 'fit-contain',
    title: 'Fit the selected clips inside the frame',
    group: 'Picture',
    run: () => cmd.fitSelected('contain'),
  },
  {
    id: 'fit-all-cover',
    title: 'Fill the frame with all clips',
    group: 'Picture',
    run: () => cmd.fitAll('cover'),
  },
  {
    id: 'fit-all-blur',
    title: 'Put all clips on a blurred copy',
    group: 'Picture',
    run: () => cmd.fitAll('blur'),
  },
  {
    id: 'open-looks',
    title: 'Browse looks',
    group: 'Picture',
    run: () => cmd.openLibrary('looks', true),
  },
  {
    id: 'look-all',
    title: 'Use the look for all clips',
    group: 'Picture',
    run: () => cmd.lookForAll(),
  },
  { id: 'look-none', title: 'Remove the look', group: 'Picture', run: () => cmd.applyLook(null) },
];

/** How long the clips last that are cut to the beat. Of a song that has three beats in a bar, four are a bar. */
const CUTS_TO_BEAT: readonly (readonly [string, number | 'nearest'])[] = [
  ['every beat', 1],
  ['every 2 beats', 2],
  ['every 4 beats', 4],
  ['every 8 beats', 8],
  ['nearest beat', 'nearest'],
];

/** What goes by what is heard in the clips. */
const HEAR_COMMANDS: Command[] = [
  {
    id: 'captions-from-text',
    title: 'Captions: paste what is said…',
    group: 'Insert',
    run: () => cmd.captionsFromText(),
  },
  {
    id: 'caption-begins',
    title: 'Caption: it begins here',
    group: 'Edit',
    run: () => void cmd.captionBegins(),
  },
  { id: 'caption-check', title: 'Next caption to check', group: 'Edit', run: () => cmd.checkCaption() },
  {
    id: 'caption-tap',
    title: 'Tap along with the captions',
    group: 'Edit',
    run: () => void cmd.tapCaptions(),
  },
  {
    id: 'clear-voice',
    title: 'Clear voice: on or off',
    group: 'Audio',
    run: () => cmd.toggleClearVoice(),
  },
  { id: 'pauses', title: 'Remove pauses…', group: 'Audio', run: () => cmd.removePauses() },
  { id: 'line-up', title: 'Line up by sound', group: 'Audio', run: () => void cmd.lineUp() },
  { id: 'beats', title: 'Mark the beats', group: 'Audio', run: () => void cmd.markBeats() },
  {
    id: 'beats-double',
    title: 'Beats: twice as many',
    group: 'Audio',
    run: () => cmd.putBeatsRight('double'),
  },
  {
    id: 'beats-half',
    title: 'Beats: half as many',
    group: 'Audio',
    run: () => cmd.putBeatsRight('half'),
  },
  {
    id: 'beats-other',
    title: 'Beats: move by half a beat',
    group: 'Audio',
    run: () => cmd.putBeatsRight('other'),
  },
  {
    id: 'beats-bar',
    title: 'Beats: a bar begins at the playhead',
    group: 'Audio',
    run: () => cmd.putBeatsRight('bar'),
  },
  {
    id: 'beats-none',
    title: 'Beats: remove them',
    group: 'Audio',
    run: () => cmd.putBeatsRight('none'),
  },
  ...CUTS_TO_BEAT.map(([name, every]): Command => ({
    id: `to-beat-${every}`,
    title: `Time the cuts to the beat: ${name}`,
    group: 'Edit',
    run: () => void cmd.cutToBeat(every),
  })),
];

/** What is done to the sound of a whole track, or of all of them. It comes after what is done to a clip. */
const SOUND_COMMANDS: Command[] = [
  {
    id: 'duck',
    title: 'Lower a track while somebody speaks',
    group: 'Audio',
    run: () => cmd.toggleDucking(),
  },
  {
    id: 'loudness',
    title: 'Measure how loud the video is',
    group: 'Audio',
    run: () => void cmd.measureLoudness(),
  },
];

/**
 * Rows of the inspector by name. They change nothing by themselves: they open the panel at the row that
 * does. They stand before the commands of the timeline, because whoever looks for "louder" or
 * "faster" means the clip first.
 */
const ROW_COMMANDS: Command[] = [
  {
    id: 'edit-letters',
    title: 'Change the font, size and colour of titles',
    group: 'Picture',
    run: () => cmd.showRow('font'),
  },
  {
    id: 'captions-list',
    title: 'Show all captions as a list',
    group: 'View',
    run: () => cmd.showCaptions(),
  },
  {
    id: 'edit-words',
    title: 'Show the words as they are spoken',
    group: 'Picture',
    run: () => cmd.showRow('words'),
  },
  {
    id: 'edit-size',
    title: 'Change the size of the selected clips',
    group: 'Picture',
    run: () => cmd.showRow('scaleX'),
  },
  {
    id: 'edit-position',
    title: 'Move the selected clips in the frame',
    group: 'Picture',
    run: () => cmd.showRow('x'),
  },
  {
    id: 'edit-rotation',
    title: 'Rotate the selected clips',
    group: 'Picture',
    run: () => cmd.showRow('rotation'),
  },
  { id: 'edit-flip', title: 'Flip the selected clips', group: 'Picture', run: () => cmd.showRow('flip') },
  {
    id: 'edit-opacity',
    title: 'Change the opacity of the selected clips',
    group: 'Picture',
    run: () => cmd.showRow('opacity'),
  },
  {
    id: 'edit-blend',
    title: 'Blend the selected clips with what is below',
    group: 'Picture',
    run: () => cmd.showRow('blend'),
  },
  {
    id: 'edit-look',
    title: 'Change the strength of the look',
    group: 'Picture',
    run: () => cmd.showRow('fx:look:amount'),
  },
  { id: 'edit-mask', title: 'Mask the selected clips', group: 'Picture', run: () => cmd.showRow('mask') },
  { id: 'edit-crop', title: 'Crop the selected clips', group: 'Picture', run: () => cmd.showRow('cropL') },
  {
    id: 'edit-speed',
    title: 'Change the speed of the selected clips',
    group: 'Picture',
    keys: ['mod+r'],
    // Without a clip that has a speed it is the browser's, which loads the page again.
    when: () => {
      const p = currentSession()?.store.get();
      return !!p && ui().selection.some((id) => hasSpeed(p.clips[id]));
    },
    run: () => cmd.showRow('speed'),
  },
  {
    id: 'edit-volume',
    title: 'Change the volume of the selected clips',
    group: 'Audio',
    run: () => cmd.showRow('volume'),
  },
];

export const COMMANDS: Command[] = [
  // Playback
  { id: 'play', title: 'Play / Pause', group: 'Playback', keys: ['space'], run: () => cmd.togglePlay() },
  {
    id: 'shuttle-back',
    title: 'Shuttle backwards',
    group: 'Playback',
    keys: ['j'],
    run: () => cmd.shuttle(-1),
  },
  { id: 'shuttle-stop', title: 'Stop', group: 'Playback', keys: ['k'], run: () => cmd.stop() },
  { id: 'shuttle-fwd', title: 'Shuttle forwards', group: 'Playback', keys: ['l'], run: () => cmd.shuttle(1) },
  {
    id: 'step-back',
    title: 'Step back one frame',
    group: 'Playback',
    keys: ['arrowleft'],
    run: () => cmd.step(-1),
    repeat: true,
  },
  {
    id: 'step-fwd',
    title: 'Step forward one frame',
    group: 'Playback',
    keys: ['arrowright'],
    run: () => cmd.step(1),
    repeat: true,
  },
  {
    id: 'jump-back',
    title: 'Jump back one second',
    group: 'Playback',
    keys: ['shift+arrowleft'],
    run: () => cmd.step(-fps()),
    repeat: true,
  },
  {
    id: 'jump-fwd',
    title: 'Jump forward one second',
    group: 'Playback',
    keys: ['shift+arrowright'],
    run: () => cmd.step(fps()),
    repeat: true,
  },
  {
    id: 'prev-edit',
    title: 'Go to previous edit',
    group: 'Playback',
    keys: ['arrowup'],
    run: () => cmd.prevEdit(),
    repeat: true,
  },
  {
    id: 'next-edit',
    title: 'Go to next edit',
    group: 'Playback',
    keys: ['arrowdown'],
    run: () => cmd.nextEdit(),
    repeat: true,
  },
  {
    id: 'prev-keyframe',
    title: 'Go to previous keyframe of the selection',
    group: 'Playback',
    keys: ['['],
    run: () => cmd.goToKeyframe(-1),
    repeat: true,
  },
  {
    id: 'next-keyframe',
    title: 'Go to next keyframe of the selection',
    group: 'Playback',
    keys: [']'],
    run: () => cmd.goToKeyframe(1),
    repeat: true,
  },
  { id: 'go-start', title: 'Go to start', group: 'Playback', keys: ['home'], run: () => cmd.goStart() },
  { id: 'go-end', title: 'Go to end', group: 'Playback', keys: ['end'], run: () => cmd.goEnd() },
  {
    id: 'loop',
    title: 'Toggle loop playback',
    group: 'Playback',
    keys: ['mod+l'],
    run: () => cmd.toggleLoop(),
  },
  {
    id: 'play-range',
    title: 'Play in to out',
    group: 'Playback',
    keys: ['p'],
    run: () => cmd.playRange(),
  },
  {
    id: 'play-around',
    title: 'Play around the playhead',
    group: 'Playback',
    keys: ['shift+p', 'shift+k', 'slash'],
    run: () => cmd.playAround(),
  },
  {
    id: 'step-sound',
    title: 'Toggle sound while stepping and dragging',
    group: 'Playback',
    run: () => cmd.toggleStepSound(),
  },
  {
    id: 'match-frame',
    title: 'Match frame (open the source at the playhead)',
    group: 'Playback',
    keys: ['f'],
    run: () => cmd.matchFrame(),
  },

  // Edit
  { id: 'undo', title: 'Undo', group: 'Edit', keys: ['mod+z'], run: () => cmd.undo(), repeat: true },
  {
    id: 'redo',
    title: 'Redo',
    group: 'Edit',
    keys: ['mod+shift+z', 'mod+y'],
    run: () => cmd.redo(),
    repeat: true,
  },
  { id: 'cut', title: 'Cut', group: 'Edit', keys: ['mod+x'], run: () => cmd.cut() },
  { id: 'copy', title: 'Copy', group: 'Edit', keys: ['mod+c'], run: () => cmd.copy() },
  { id: 'paste', title: 'Paste at playhead', group: 'Edit', keys: ['mod+v'], run: () => cmd.paste() },
  {
    id: 'paste-insert',
    title: 'Paste insert at playhead',
    group: 'Edit',
    keys: ['mod+shift+v'],
    run: () => cmd.pasteInsert(),
  },
  { id: 'duplicate', title: 'Duplicate', group: 'Edit', keys: ['mod+d'], run: () => cmd.duplicate() },
  {
    id: 'copy-attrs',
    title: 'Copy attributes',
    group: 'Edit',
    keys: ['mod+alt+c'],
    run: () => cmd.copyAttributes(),
  },
  {
    id: 'paste-attrs',
    title: 'Paste attributes',
    group: 'Edit',
    keys: ['mod+alt+v'],
    run: () => cmd.pasteAttributes(),
  },
  {
    id: 'choose-attrs',
    title: 'Paste attributes: choose which…',
    group: 'Edit',
    keys: ['mod+alt+shift+v'],
    run: () => cmd.chooseAttributes(),
  },
  {
    id: 'paste-grade',
    title: 'Paste attributes: grade only',
    group: 'Edit',
    run: () => cmd.pasteAttributes(['grade']),
  },
  {
    id: 'paste-look',
    title: 'Paste attributes: look only',
    group: 'Edit',
    run: () => cmd.pasteAttributes(['look', 'keyframes']),
  },
  {
    id: 'paste-effects',
    title: 'Paste attributes: effects only',
    group: 'Edit',
    run: () => cmd.pasteAttributes(['effects', 'keyframes']),
  },
  {
    id: 'paste-text',
    title: 'Paste attributes: title style only',
    group: 'Edit',
    run: () => cmd.pasteAttributes(['text']),
  },
  {
    id: 'paste-transform',
    title: 'Paste attributes: transform only',
    group: 'Edit',
    run: () => cmd.pasteAttributes(['transform', 'keyframes']),
  },
  {
    id: 'paste-sound',
    title: 'Paste attributes: volume, pan and fades only',
    group: 'Edit',
    run: () => cmd.pasteAttributes(['sound', 'keyframes']),
  },
  { id: 'select-all', title: 'Select all', group: 'Edit', keys: ['mod+a'], run: () => cmd.selectAll() },
  {
    id: 'select-right',
    title: 'Select all clips to the right of the playhead',
    group: 'Edit',
    keys: ['shift+end'],
    run: () => cmd.selectBeside('right'),
  },
  {
    id: 'select-left',
    title: 'Select all clips to the left of the playhead',
    group: 'Edit',
    keys: ['shift+home'],
    run: () => cmd.selectBeside('left'),
  },
  {
    id: 'select-under',
    title: 'Select clip under playhead',
    group: 'Edit',
    keys: ['shift+v'],
    run: () => cmd.selectUnderPlayhead(),
  },
  {
    id: 'select-next',
    title: 'Select next clip',
    group: 'Edit',
    keys: ['mod+arrowdown'],
    run: () => cmd.selectClip(1),
    repeat: true,
  },
  {
    id: 'select-prev',
    title: 'Select previous clip',
    group: 'Edit',
    keys: ['mod+arrowup'],
    run: () => cmd.selectClip(-1),
    repeat: true,
  },
  {
    id: 'select-next-add',
    title: 'Add next clip to selection',
    group: 'Edit',
    keys: ['mod+shift+arrowdown'],
    run: () => cmd.selectClip(1, true),
    repeat: true,
  },
  {
    id: 'select-prev-add',
    title: 'Add previous clip to selection',
    group: 'Edit',
    keys: ['mod+shift+arrowup'],
    run: () => cmd.selectClip(-1, true),
    repeat: true,
  },
  { id: 'deselect', title: 'Deselect all', group: 'Edit', keys: ['escape'], run: () => cmd.deselect() },
  {
    id: 'delete',
    title: 'Delete',
    group: 'Edit',
    keys: ['delete', 'backspace'],
    run: () => cmd.delete(false),
  },
  {
    id: 'ripple-delete',
    title: 'Ripple delete',
    group: 'Edit',
    keys: ['shift+delete', 'shift+backspace'],
    run: () => cmd.delete(true),
  },
  // Without a key here: Enter and F2 start the typing, and those are the viewer's to take (see
  // `TitleEditor`). In this list Enter would be taken from every button that kept the focus of a
  // click, since `handleKey` does not ask what control a key was pressed on.
  { id: 'edit-text', title: 'Type into the selected title', group: 'Edit', run: typeIntoTitle },
  // Without keys: they are found by name in the palette, and on the clip in the inspector.
  { id: 'ramp-none', title: 'Speed ramp: None', group: 'Edit', run: () => cmd.setRamp('none') },
  ...RAMP_COMMANDS.map(([id, shape]): Command => ({
    id,
    title: `Speed ramp: ${RAMP_SHAPE_NAMES[shape]}`,
    group: 'Edit',
    run: () => cmd.setRamp(shape),
  })),
  {
    id: 'ramp-add-point',
    title: 'Add ramp point at playhead',
    group: 'Edit',
    run: () => void cmd.addRampPoint(),
  },
  { id: 'keep-pitch', title: 'Keep pitch: on or off', group: 'Edit', run: () => cmd.setKeepPitch() },

  ...SEE_COMMANDS,
  ...ROW_COMMANDS,

  // Timeline
  {
    id: 'split',
    title: 'Split at playhead',
    group: 'Timeline',
    keys: ['mod+b', 's'],
    run: () => cmd.split(),
  },
  {
    id: 'normalize-14',
    title: 'Normalise loudness to −14 LUFS (streaming)',
    group: 'Audio',
    keys: [],
    run: () => void cmd.normalizeLoudness(-14),
  },
  {
    id: 'normalize-16',
    title: 'Normalise loudness to −16 LUFS (podcast)',
    group: 'Audio',
    keys: [],
    run: () => void cmd.normalizeLoudness(-16),
  },
  {
    id: 'normalize-23',
    title: 'Normalise loudness to −23 LUFS (broadcast)',
    group: 'Audio',
    keys: [],
    run: () => void cmd.normalizeLoudness(-23),
  },
  {
    id: 'voiceover',
    title: 'Record voiceover (start / stop)',
    group: 'Timeline',
    keys: ['shift+r'],
    run: () => void cmd.toggleVoiceover(),
  },
  {
    id: 'freeze-frame',
    title: 'Freeze frame at playhead',
    group: 'Timeline',
    keys: ['shift+f'],
    run: () => cmd.freezeFrame(),
  },
  {
    id: 'trim-start',
    title: 'Ripple trim start to playhead',
    group: 'Timeline',
    keys: ['q'],
    run: () => cmd.trimToPlayhead('start'),
  },
  {
    id: 'trim-end',
    title: 'Ripple trim end to playhead',
    group: 'Timeline',
    keys: ['w'],
    run: () => cmd.trimToPlayhead('end'),
  },
  {
    id: 'trim-edge-left',
    title: 'Trim nearest edge left',
    group: 'Timeline',
    keys: ['mod+arrowleft'],
    run: () => cmd.trimEdge(-1),
    repeat: true,
  },
  {
    id: 'trim-edge-right',
    title: 'Trim nearest edge right',
    group: 'Timeline',
    keys: ['mod+arrowright'],
    run: () => cmd.trimEdge(1),
    repeat: true,
  },
  {
    id: 'trim-edge-left-5',
    title: 'Trim nearest edge left 5 frames',
    group: 'Timeline',
    keys: ['mod+shift+arrowleft'],
    run: () => cmd.trimEdge(-5),
    repeat: true,
  },
  {
    id: 'trim-edge-right-5',
    title: 'Trim nearest edge right 5 frames',
    group: 'Timeline',
    keys: ['mod+shift+arrowright'],
    run: () => cmd.trimEdge(5),
    repeat: true,
  },
  {
    id: 'extend-edit',
    title: 'Extend edit to playhead',
    group: 'Timeline',
    keys: ['e'],
    run: () => cmd.extendEdit(),
  },
  {
    id: 'move-into-sync',
    title: 'Move into sync',
    group: 'Edit',
    run: () => cmd.putInSync('move'),
  },
  {
    id: 'slip-into-sync',
    title: 'Slip into sync',
    group: 'Edit',
    run: () => cmd.putInSync('slip'),
  },
  {
    id: 'default-transition',
    title: 'Add default transition',
    group: 'Timeline',
    keys: ['shift+d'],
    run: () => cmd.addDefaultTransition(),
  },
  {
    id: 'crossfade',
    title: 'Add crossfade between sounds',
    group: 'Audio',
    keys: ['mod+shift+d'],
    run: () => cmd.addCrossfade(),
  },
  {
    id: 'close-gap',
    title: 'Close gap at playhead',
    group: 'Timeline',
    keys: ['shift+g'],
    run: () => cmd.closeGapAtPlayhead(),
  },
  {
    id: 'nudge-left',
    title: 'Nudge selection left',
    group: 'Timeline',
    // With Alt as in Premiere, where the browser would otherwise leave the project for the page before it.
    keys: ['comma', 'alt+arrowleft'],
    run: () => cmd.nudge(-1),
    repeat: true,
  },
  {
    id: 'nudge-right',
    title: 'Nudge selection right',
    group: 'Timeline',
    keys: ['period', 'alt+arrowright'],
    run: () => cmd.nudge(1),
    repeat: true,
  },
  {
    id: 'nudge-left-10',
    title: 'Nudge selection left 10 frames',
    group: 'Timeline',
    keys: ['shift+comma', 'alt+shift+arrowleft'],
    run: () => cmd.nudge(-10),
    repeat: true,
  },
  {
    id: 'nudge-right-10',
    title: 'Nudge selection right 10 frames',
    group: 'Timeline',
    keys: ['shift+period', 'alt+shift+arrowright'],
    run: () => cmd.nudge(10),
    repeat: true,
  },
  {
    id: 'slip-left',
    title: 'Slip left by one frame',
    group: 'Timeline',
    keys: ['alt+comma'],
    run: () => cmd.slip(-1),
    repeat: true,
  },
  {
    id: 'slip-right',
    title: 'Slip right by one frame',
    group: 'Timeline',
    keys: ['alt+period'],
    run: () => cmd.slip(1),
    repeat: true,
  },
  {
    id: 'slip-left-10',
    title: 'Slip left by ten frames',
    group: 'Timeline',
    keys: ['alt+shift+comma'],
    run: () => cmd.slip(-10),
    repeat: true,
  },
  {
    id: 'slip-right-10',
    title: 'Slip right by ten frames',
    group: 'Timeline',
    keys: ['alt+shift+period'],
    run: () => cmd.slip(10),
    repeat: true,
  },
  {
    id: 'slide-left',
    title: 'Slide left by one frame',
    group: 'Timeline',
    keys: ['mod+alt+comma'],
    run: () => cmd.slide(-1),
    repeat: true,
  },
  {
    id: 'slide-right',
    title: 'Slide right by one frame',
    group: 'Timeline',
    keys: ['mod+alt+period'],
    run: () => cmd.slide(1),
    repeat: true,
  },
  {
    id: 'slide-left-10',
    title: 'Slide left by ten frames',
    group: 'Timeline',
    keys: ['mod+alt+shift+comma'],
    run: () => cmd.slide(-10),
    repeat: true,
  },
  {
    id: 'slide-right-10',
    title: 'Slide right by ten frames',
    group: 'Timeline',
    keys: ['mod+alt+shift+period'],
    run: () => cmd.slide(10),
    repeat: true,
  },
  {
    id: 'nudge-up',
    title: 'Move selection up a track',
    group: 'Timeline',
    keys: ['alt+arrowup'],
    run: () => cmd.nudgeTrack(1),
  },
  {
    id: 'nudge-down',
    title: 'Move selection down a track',
    group: 'Timeline',
    keys: ['alt+arrowdown'],
    run: () => cmd.nudgeTrack(-1),
  },
  {
    id: 'enable',
    title: 'Enable / disable clip',
    group: 'Timeline',
    keys: ['d'],
    run: () => cmd.toggleEnabled(),
  },
  { id: 'link', title: 'Link clips', group: 'Timeline', keys: ['mod+g'], run: () => cmd.link() },
  { id: 'unlink', title: 'Unlink clips', group: 'Timeline', keys: ['mod+shift+g'], run: () => cmd.unlink() },
  {
    id: 'make-compound',
    title: 'Make compound clip',
    group: 'Timeline',
    keys: ['alt+g'],
    run: () => cmd.makeCompound(),
  },
  {
    id: 'take-apart',
    title: 'Take apart compound clip',
    group: 'Timeline',
    keys: ['alt+shift+g'],
    run: () => void cmd.takeApart(),
  },
  // Enter opens the selected compound clip as well: it is handled where Enter on a title is,
  // because Enter belongs to whatever has the focus first.
  { id: 'open-compound', title: 'Open compound clip', group: 'Timeline', run: () => cmd.openCompound() },
  {
    id: 'back-to-parent',
    title: 'Back to the timeline outside',
    group: 'Timeline',
    keys: ['u'],
    run: () => cmd.backToParent(),
  },
  {
    id: 'make-independent',
    title: 'Make independent copy',
    group: 'Timeline',
    run: () => cmd.makeIndependent(),
  },
  {
    id: 'delete-unused-compounds',
    title: 'Delete unused compound clips',
    group: 'Timeline',
    run: () => cmd.deleteUnusedSequences(),
  },
  {
    id: 'snapping',
    title: 'Toggle snapping',
    group: 'Timeline',
    keys: ['n'],
    run: () => ui().set({ snapping: !ui().snapping }),
  },
  {
    id: 'ripple-mode',
    title: 'Toggle ripple editing',
    group: 'Timeline',
    keys: ['r'],
    run: () => ui().set({ rippleMode: !ui().rippleMode }),
  },
  {
    id: 'linked-selection',
    title: 'Toggle linked selection',
    group: 'Timeline',
    keys: ['mod+shift+l'],
    run: () => ui().set({ linkedSelection: !ui().linkedSelection }),
  },
  { id: 'add-video-track', title: 'Add video track', group: 'Timeline', run: () => cmd.addTrack('video') },
  { id: 'add-audio-track', title: 'Add audio track', group: 'Timeline', run: () => cmd.addTrack('audio') },

  // Markers & range
  {
    id: 'marker',
    title: 'Add marker, or open the one here',
    group: 'Markers',
    keys: ['m'],
    run: () => cmd.addMarker(),
  },
  {
    id: 'next-marker',
    title: 'Go to next marker',
    group: 'Markers',
    keys: ['shift+m'],
    run: () => cmd.goToMarker(1),
    repeat: true,
  },
  {
    id: 'prev-marker',
    title: 'Go to previous marker',
    group: 'Markers',
    keys: ['mod+shift+m', 'alt+m'],
    run: () => cmd.goToMarker(-1),
    repeat: true,
  },
  {
    id: 'mark-in',
    title: 'Mark in',
    group: 'Markers',
    keys: ['i'],
    run: () => cmd.markIn(),
  },
  {
    id: 'mark-out',
    title: 'Mark out',
    group: 'Markers',
    keys: ['o'],
    run: () => cmd.markOut(),
  },
  { id: 'mark-clip', title: 'Mark clip', group: 'Markers', keys: ['x'], run: () => cmd.markClip() },
  { id: 'go-in', title: 'Go to in', group: 'Markers', keys: ['shift+i'], run: () => cmd.goToRange('in') },
  { id: 'go-out', title: 'Go to out', group: 'Markers', keys: ['shift+o'], run: () => cmd.goToRange('out') },
  {
    id: 'clear-range',
    title: 'Clear in and out',
    group: 'Markers',
    keys: ['alt+x'],
    run: () => cmd.clearRange(),
  },
  {
    id: 'markers-follow',
    title: 'Toggle markers and comments follow ripple edits',
    group: 'Markers',
    run: () => cmd.toggleMarkersFollow(),
  },

  // Tools
  {
    id: 'tool-select',
    title: 'Selection tool',
    group: 'Tools',
    keys: ['v', 'a'],
    run: () => cmd.setTool('select'),
  },
  {
    id: 'tool-blade',
    title: 'Blade tool',
    group: 'Tools',
    keys: ['b', 'c'],
    run: () => cmd.setTool('blade'),
  },
  { id: 'tool-slip', title: 'Slip tool', group: 'Tools', keys: ['y'], run: () => cmd.setTool('slip') },
  { id: 'tool-hand', title: 'Hand tool', group: 'Tools', keys: ['h'], run: () => cmd.setTool('hand') },

  // View
  {
    id: 'zoom-in',
    title: 'Zoom in timeline',
    group: 'View',
    keys: ['equal', 'mod+equal', 'shift+equal', 'mod+shift+equal'],
    run: () => cmd.zoom(1.4),
    repeat: true,
  },
  {
    id: 'zoom-out',
    title: 'Zoom out timeline',
    group: 'View',
    keys: ['minus', 'mod+minus'],
    run: () => cmd.zoom(1 / 1.4),
    repeat: true,
  },
  {
    id: 'zoom-fit',
    title: 'Fit timeline to window',
    group: 'View',
    keys: ['shift+z', 'backslash'],
    run: () => cmd.zoomFit(),
  },
  {
    id: 'zoom-selection',
    title: 'Zoom timeline to selection',
    group: 'View',
    keys: ['z'],
    run: () => cmd.zoomToSelection(),
  },
  {
    id: 'reveal-in-pool',
    title: 'Show in the library',
    group: 'View',
    run: () => cmd.revealInPool(),
  },
  {
    id: 'full-screen',
    title: 'Picture on the full screen',
    group: 'View',
    keys: ['mod+shift+f'],
    run: () => cmd.toggleFullScreen(),
  },
  {
    id: 'ws-edit',
    title: 'Edit workspace',
    group: 'View',
    keys: ['shift+1'],
    run: () => cmd.openWorkspace('edit'),
  },
  {
    id: 'ws-color',
    title: 'Colour workspace',
    group: 'View',
    keys: ['shift+2'],
    run: () => cmd.openWorkspace('color'),
  },
  {
    id: 'ws-audio',
    title: 'Audio workspace',
    group: 'View',
    keys: ['shift+3'],
    run: () => cmd.openWorkspace('audio'),
  },
  {
    id: 'reset-panels',
    title: 'Reset panel sizes',
    group: 'View',
    run: () => cmd.resetPanels(),
  },
  {
    id: 'next-panel',
    title: 'Next panel',
    group: 'View',
    keys: ['f6'],
    anywhere: true,
    run: () => cmd.focusPanel(1),
  },
  {
    id: 'prev-panel',
    title: 'Previous panel',
    group: 'View',
    keys: ['shift+f6'],
    anywhere: true,
    run: () => cmd.focusPanel(-1),
  },
  {
    id: 'palette',
    title: 'Command palette',
    group: 'View',
    keys: ['mod+k', 'mod+shift+p'],
    run: () => ui().set({ dialog: 'palette' }),
  },
  {
    id: 'shortcuts',
    title: 'Keyboard shortcuts',
    group: 'View',
    keys: ['shift+slash'],
    run: () => ui().set({ dialog: 'shortcuts' }),
  },
  {
    id: 'guide',
    title: 'Guide',
    group: 'View',
    run: () => openGuide(),
  },
  {
    id: 'comments',
    title: 'Toggle comments',
    group: 'View',
    keys: ['shift+c'],
    run: () => cmd.toggleComments(),
  },
  {
    id: 'safe-areas',
    title: 'Toggle safe areas',
    group: 'View',
    keys: ['shift+quote'],
    run: () => ui().set({ showSafeAreas: !ui().showSafeAreas }),
  },
  {
    id: 'stats',
    title: 'Toggle performance stats',
    group: 'View',
    run: () => ui().set({ showStats: !ui().showStats }),
  },

  // Insert
  { id: 'add-text', title: 'Add title', group: 'Insert', keys: ['t'], run: () => cmd.addTitle() },
  { id: 'add-shape', title: 'Add rectangle', group: 'Insert', run: () => cmd.addShape({ kind: 'rect' }) },
  { id: 'add-solid', title: 'Add solid colour', group: 'Insert', run: () => cmd.addSolid() },
  { id: 'add-adjustment', title: 'Add adjustment layer', group: 'Insert', run: () => cmd.addAdjustment() },
  {
    id: 'source-insert',
    title: 'Insert from the source monitor',
    group: 'Insert',
    keys: ['f9'],
    run: () => cmd.addFromSource('insert'),
  },
  {
    id: 'source-over',
    title: 'Overwrite from the source monitor',
    group: 'Insert',
    keys: ['f10'],
    run: () => cmd.addFromSource('over'),
  },
  {
    id: 'source-free',
    title: 'Add from the source monitor on a free track',
    group: 'Insert',
    run: () => cmd.addFromSource('free'),
  },
  {
    id: 'source-close',
    title: 'Close the source monitor',
    group: 'Insert',
    run: () => cmd.closeSource(),
  },

  // File
  { id: 'import', title: 'Import media…', group: 'File', keys: ['mod+i'], run: () => void cmd.importMedia() },
  {
    id: 'import-captions',
    title: 'Import captions (.srt, .vtt)…',
    group: 'File',
    run: () => void cmd.importCaptions(),
  },
  {
    id: 'create-proxies',
    title: 'Create proxies for large media',
    group: 'File',
    keys: [],
    run: () => cmd.createProxies(),
  },
  {
    id: 'toggle-proxies',
    title: 'Toggle preview from proxies',
    group: 'File',
    keys: [],
    run: () => cmd.toggleProxies(),
  },
  { id: 'sample', title: 'Load sample project', group: 'File', run: () => void cmd.loadSample() },
  {
    id: 'export',
    title: 'Export…',
    group: 'File',
    keys: ['mod+e', 'mod+m'],
    run: () => ui().set({ dialog: 'export' }),
  },
  { id: 'share', title: 'Share…', group: 'File', run: () => ui().set({ dialog: 'share' }) },
  {
    id: 'save-file',
    title: 'Save project file',
    group: 'File',
    keys: ['mod+s'],
    run: () => cmd.saveProjectFile(),
  },
  {
    id: 'open-file',
    title: 'Open project file…',
    group: 'File',
    keys: ['mod+o'],
    run: () => void cmd.openProjectFile(),
  },
  {
    id: 'replace-file',
    title: 'Replace this project with a project file…',
    group: 'File',
    run: () => void cmd.replaceWithProjectFile(),
  },
  {
    id: 'still',
    title: 'Export current frame as PNG',
    group: 'File',
    keys: ['mod+shift+e'],
    run: () => void cmd.captureStill(),
  },
  { id: 'export-srt', title: 'Export captions (.srt)', group: 'File', run: () => cmd.exportSubtitles() },
  { id: 'export-edl', title: 'Export edit decision list (.edl)', group: 'File', run: () => cmd.exportEdl() },
  { id: 'versions', title: 'Version history…', group: 'File', run: () => ui().set({ dialog: 'versions' }) },
  {
    id: 'project-settings',
    title: 'Project settings…',
    group: 'File',
    run: () => ui().set({ dialog: 'project' }),
  },

  ...PICTURE_COMMANDS,
  ...HEAR_COMMANDS,
  ...SOUND_COMMANDS,
  ...MAKE_COMMANDS,
];

const index = new Map<string, Command>();
for (const c of COMMANDS) for (const k of c.keys ?? []) index.set(k, c);

/** The shortcut a menu entry or a tooltip shows for the command `id`: its first one, if it has any. */
export function shortcutOf(id: string): string | undefined {
  return COMMANDS.find((c) => c.id === id)?.keys?.[0];
}

export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return (
    el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable
  );
}

/**
 * Whether Space belongs to the control it was pressed on. A button, switch, tab or option that the
 * keyboard has brought focus to is operated with Space, like anywhere else. One that only kept the
 * focus of the click that last pressed it is not being operated: there Space stays the transport's.
 */
export function spaceOperates(target: EventTarget | null, byKeyboard = focusedByKeyboard()): boolean {
  const el = target as Element | null;
  if (!byKeyboard || typeof el?.matches !== 'function') return false;
  return el.matches('button, [role=switch], [role=tab], [role=option]');
}

/**
 * The keys that do something else while the source monitor is open: the command each of them runs,
 * and what the list of the shortcuts calls it there. With null it does nothing, because what it does
 * over the timeline would be done behind the monitor. What plays, steps and marks finds the picture
 * that is seen by itself and is not in here.
 */
export const MONITOR_KEYS: Readonly<Record<string, { id: string; title: string } | null>> = {
  comma: { id: 'source-insert', title: 'Insert' },
  period: { id: 'source-over', title: 'Overwrite' },
  'shift+period': { id: 'source-free', title: 'Add on top' },
  escape: { id: 'source-close', title: 'Close' },
  'shift+comma': null,
  'alt+comma': null,
  'alt+period': null,
  'alt+shift+comma': null,
  'alt+shift+period': null,
  'alt+arrowleft': null,
  'alt+arrowright': null,
  'alt+shift+arrowleft': null,
  'alt+shift+arrowright': null,
  'mod+alt+comma': null,
  'mod+alt+period': null,
  'mod+alt+shift+comma': null,
  'mod+alt+shift+period': null,
};

/** The key that runs the command `id` while the source monitor is open, for the tooltips there. */
export const monitorKeyOf = (id: string): string | undefined =>
  Object.keys(MONITOR_KEYS).find((keys) => MONITOR_KEYS[keys]?.id === id);

/**
 * The few keys that mean the same wherever the keyboard is, in a field too. Fields and sliders keep the
 * keys pressed in them to themselves, so these are asked for before any of those hears of them.
 */
export function handleKeyFirst(e: KeyboardEvent): boolean {
  if (e.isComposing || useUI.getState().dialog || layerOpen()) return false;
  const c = index.get(eventKeys(e));
  if (!c?.anywhere) return false;
  e.preventDefault();
  e.stopPropagation();
  if (!e.repeat) c.run();
  return true;
}

/** Global key handler. Returns true when the event was consumed. */
export function handleKey(e: KeyboardEvent): boolean {
  if (isTyping(e.target)) return false;
  // Nothing here acts behind a dialog, the palette or an open menu, whether or not it is one the
  // UI state knows about (confirmations are not) and wherever focus is at that moment.
  if (useUI.getState().dialog || layerOpen()) return false;
  // Nor on a project that is not there. Behind the notice that it cannot be had stands a document
  // nothing was ever put into, and what a key put into it now would be merged into the project
  // the day it arrives.
  if (currentSession()?.store.isEmpty()) return false;
  const keys = eventKeys(e);
  if (keys === 'space' && spaceOperates(e.target)) return false;
  if (holdKey(e, keys)) return true;
  const overFile = useUI.getState().sourceAsset !== null && Object.hasOwn(MONITOR_KEYS, keys);
  const c = overFile ? COMMANDS.find(({ id }) => id === MONITOR_KEYS[keys]?.id) : index.get(keys);
  if (overFile && !c) {
    e.preventDefault();
    return true;
  }
  if (!c || (c.when && !c.when())) return false;
  if (e.repeat && !c.repeat) {
    e.preventDefault();
    return true;
  }
  e.preventDefault();
  c.run();
  return true;
}
