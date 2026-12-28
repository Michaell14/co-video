/**
 * What the ruler and the lane canvases paint with. The values are stated once, in the timeline's
 * stylesheet, as custom properties derived from the design tokens. A canvas cannot use those as
 * they stand, so they are resolved here the first time one is drawn.
 */
export interface CanvasTheme {
  rulerLabel: string;
  tick: string;
  tickMinor: string;
  /** Laid over thumbnails so that labels and handles stay readable on bright footage. */
  thumbShade: string;
  /** Laid over the part of a waveform that a fade turns down. */
  fadeShade: string;
  /** The stretch of a waveform that has not been analysed yet. */
  pending: string;
  /** The label strip of a clip whose media is missing. */
  offlineLabel: string;
  /** The stretch of a compound clip that has nothing in it, and the lines across it. */
  emptyShade: string;
  emptyHatch: string;
  /** The same over a stretch in which a clip is without its picture, or its sound. */
  lostShade: string;
  lostHatch: string;
  /** The same over a pause that will be taken out of what somebody says. */
  pauseShade: string;
  pauseHatch: string;
  /** A beat of a song, and one with which a bar begins. */
  beat: string;
  beatOne: string;
  /** The level line of a sound clip, and the darker edge that sets it off from the waveform. */
  level: string;
  levelEdge: string;
  /** What a clip too narrow for an element lies on, the ring of a selected one, and a warning on one. */
  barBase: string;
  selected: string;
  warn: string;
  clipRadius: number;
  narrowClipRadius: number;
}

const COLORS = {
  rulerLabel: '--tl-ruler-label',
  tick: '--tl-tick',
  tickMinor: '--tl-tick-minor',
  thumbShade: '--tl-thumb-shade',
  fadeShade: '--tl-fade-shade',
  pending: '--tl-pending',
  offlineLabel: '--tl-offline-label',
  emptyShade: '--tl-empty-shade',
  emptyHatch: '--tl-empty-hatch',
  lostShade: '--tl-lost-shade',
  lostHatch: '--tl-lost-hatch',
  pauseShade: '--tl-pause-shade',
  pauseHatch: '--tl-pause-hatch',
  beat: '--tl-beat',
  beatOne: '--tl-beat-one',
  level: '--tl-level',
  levelEdge: '--tl-level-edge',
  barBase: '--bg-3',
  selected: '--fg-1',
  warn: '--amber',
} as const;

let theme: CanvasTheme | null = null;

/** `canvas` is any canvas inside the timeline, whose root carries the properties. */
export function canvasTheme(canvas: HTMLCanvasElement): CanvasTheme {
  if (theme) return theme;
  // A colour that is mixed from tokens only becomes one the canvas understands as the computed
  // value of a real property, so each is read through an element that has it as its colour.
  const probe = document.createElement('i');
  (canvas.parentElement ?? canvas).appendChild(probe);
  const style = getComputedStyle(probe);
  const color = (property: string): string => {
    probe.style.color = `var(${property})`;
    return style.color;
  };
  const length = (property: string): number => parseFloat(style.getPropertyValue(property)) || 0;
  const read: CanvasTheme = {
    rulerLabel: color(COLORS.rulerLabel),
    tick: color(COLORS.tick),
    tickMinor: color(COLORS.tickMinor),
    thumbShade: color(COLORS.thumbShade),
    fadeShade: color(COLORS.fadeShade),
    pending: color(COLORS.pending),
    offlineLabel: color(COLORS.offlineLabel),
    emptyShade: color(COLORS.emptyShade),
    emptyHatch: color(COLORS.emptyHatch),
    lostShade: color(COLORS.lostShade),
    lostHatch: color(COLORS.lostHatch),
    pauseShade: color(COLORS.pauseShade),
    pauseHatch: color(COLORS.pauseHatch),
    beat: color(COLORS.beat),
    beatOne: color(COLORS.beatOne),
    level: color(COLORS.level),
    levelEdge: color(COLORS.levelEdge),
    barBase: color(COLORS.barBase),
    selected: color(COLORS.selected),
    warn: color(COLORS.warn),
    clipRadius: length('--tl-clip-r'),
    narrowClipRadius: length('--tl-clip-r-narrow'),
  };
  // Kept only once the stylesheet has been seen to apply: before that every colour would read as
  // the text colour, for good.
  if (style.getPropertyValue(COLORS.tick)) theme = read;
  probe.remove();
  return read;
}
