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
  /** Where something that follows was guessed or lost. */
  doubtShade: string;
  doubtHatch: string;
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
  /** In a contrast theme alone: the edge that every such clip has there, as the wider ones, and that of a selected one. */
  barEdge: string | null;
  selectedEdge: string | null;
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
  doubtShade: '--tl-doubt-shade',
  doubtHatch: '--tl-doubt-hatch',
  pauseShade: '--tl-pause-shade',
  pauseHatch: '--tl-pause-hatch',
  beat: '--tl-beat',
  beatOne: '--tl-beat-one',
  level: '--tl-level',
  levelEdge: '--tl-level-edge',
  barBase: '--bg-3',
  selected: '--tl-bar-selected',
  warn: '--amber',
  barEdge: '--tl-bar-edge',
  selectedEdge: '--tl-bar-selected-edge',
} as const;

let theme: CanvasTheme | null = null;

/** How light a colour is as the page gives it back: `rgb(…)`, with a share after it where it has one. */
const light = (color: string): number =>
  (color.match(/[\d.]+/g) ?? []).slice(0, 3).reduce((sum, part) => sum + Number(part), 0);

/** Hear when a contrast theme is switched on or off, once the colours of the next painting are those of it. */
export function onContrast(fn: () => void): () => void {
  const contrast = typeof matchMedia === 'function' ? matchMedia('(forced-colors: active)') : null;
  const changed = (): void => {
    theme = null;
    fn();
  };
  contrast?.addEventListener('change', changed);
  return () => contrast?.removeEventListener('change', changed);
}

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
  /** One that is there in a contrast theme only. */
  const contrast = (property: string): string | null =>
    style.getPropertyValue(property) ? color(property) : null;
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
    doubtShade: color(COLORS.doubtShade),
    doubtHatch: color(COLORS.doubtHatch),
    pauseShade: color(COLORS.pauseShade),
    pauseHatch: color(COLORS.pauseHatch),
    beat: color(COLORS.beat),
    beatOne: color(COLORS.beatOne),
    level: color(COLORS.level),
    levelEdge: color(COLORS.levelEdge),
    barBase: color(COLORS.barBase),
    selected: color(COLORS.selected),
    warn: color(COLORS.warn),
    barEdge: contrast(COLORS.barEdge),
    selectedEdge: contrast(COLORS.selectedEdge),
    clipRadius: length('--tl-clip-r'),
    narrowClipRadius: length('--tl-clip-r-narrow'),
  };
  // The lanes are dark in every theme. The lighter of the two fills a selected clip, whichever the theme marks with.
  const { selected, selectedEdge } = read;
  if (selectedEdge && light(selectedEdge) > light(selected))
    Object.assign(read, { selected: selectedEdge, selectedEdge: selected });
  // Kept only once the stylesheet has been seen to apply: before that every colour would read as
  // the text colour, for good.
  if (style.getPropertyValue(COLORS.tick)) theme = read;
  probe.remove();
  return read;
}
