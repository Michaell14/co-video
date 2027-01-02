/**
 * What happens when the frame of the project gets another shape: the titles are made to fit, a logo
 * keeps its corner (see `overlays.ts`), and whoever changed it is told of the clips that leave part
 * of the frame free. All ways to change the size of the frame go through `setFrame`. The rest are
 * functions of the project, which plan and write nothing.
 */
import {
  clipEnd,
  everySequence,
  isCompound,
  tracksOf,
  viewOf,
  type Clip,
  type Edit,
  type FitMode,
  type ID,
  type Project,
  type TextProps,
} from '@tandem/core';
import {
  fitsIn,
  placeTitles,
  titleFonts,
  type FrameShape,
  type TitleIn,
  type TitlePlace,
} from '@tandem/engine';
import type { Session } from '../session/session';
import { isCaptionTrack } from './edits';
import { overlayEdits } from './overlays';
import { textsSaid } from './works';

export const frameOf = (p: Project): FrameShape => ({
  width: p.settings.width,
  height: p.settings.height,
});

/** Whether two shapes are as good as the same: 1080p and 4K are, and what differs by a pixel of rounding. */
const alike = (a: FrameShape, b: FrameShape, within: number): boolean =>
  Math.abs((a.width * b.height) / (a.height * b.width) - 1) <= within;

/** Up to here a picture that does not have the shape of the frame leaves nothing anybody would see free. */
const NEARLY = 0.01;

// ───────────────────────────────────────────────────────────────── titles ──

const placeOf = (c: Clip): TitlePlace => ({ size: c.text!.size, x: c.x, y: c.y });
const same = (a: TitlePlace, b: TitlePlace): boolean => a.size === b.size && a.x === b.x && a.y === b.y;

/**
 * The title as it was before the shape of the frame was changed for the first time, and that shape
 * (`TextProps.fitted`). As it now is, when somebody has moved or sized it since, or has made it into
 * something that would not have fitted.
 */
function before(c: Clip, now: FrameShape): TitleIn {
  const f = c.text!.fitted;
  if (f && same({ size: f[5], x: f[6], y: f[7] }, placeOf(c))) {
    const from: FrameShape = { width: f[0], height: f[1] };
    const clip = { ...c, x: f[3], y: f[4], text: { ...c.text!, size: f[2] } };
    if (fitsIn(clip, from)) return { clip, from };
  }
  return { clip: c, from: now };
}

const titlesOf = (p: Project): Clip[] =>
  Object.values(everySequence(p))
    .flatMap((seq) => Object.values(seq.clips))
    .filter((c) => c.type === 'text' && !!c.text);

/** Those of the titles that are captions. */
const captionsOf = (p: Project): Set<ID> =>
  new Set(
    Object.values(everySequence(p)).flatMap(({ tracks, clips }) =>
      Object.values(clips)
        .filter((c) => isCaptionTrack(tracks[c.trackId]))
        .map((c) => c.id),
    ),
  );

/**
 * Those of the titles that are in `to` as they were made, and yet would be changed when the frame got
 * back the shape they were made in: a line that goes from edge to edge of an upright frame is a short
 * one in a square, and would be made to fit on the way back. `placed` is where they stand in `to`.
 */
function shyOfReturn(
  titles: readonly TitleIn[],
  placed: ReadonlyMap<ID, TitlePlace>,
  to: FrameShape,
): Set<ID> {
  const out = new Set<ID>();
  const kept = titles.filter(({ clip }) => same(placed.get(clip.id)!, placeOf(clip)));
  const shapes = new Map(kept.map(({ from }) => [`${from.width}x${from.height}`, from]));
  for (const made of shapes.values()) {
    const here = kept
      .filter(({ from }) => from.width === made.width && from.height === made.height)
      .map(({ clip }): TitleIn => ({ clip, from: to }));
    const back = placeTitles(here, made);
    for (const { clip } of here) if (!same(back.get(clip.id)!, placeOf(clip))) out.add(clip.id);
  }
  return out;
}

/**
 * The edits that fit the titles of every timeline into a frame of the shape `to`, and which of
 * them have another size or place there than they were made with. Those on locked tracks are among
 * them: a lock keeps people from moving things, and a title that hangs over the edge is not kept as
 * it was. The shape they come from is the project's, or `from`.
 */
export function titleEdits(
  p: Project,
  to: FrameShape,
  from: FrameShape = frameOf(p),
): { edits: Edit[]; fitted: ID[] } {
  const clips = titlesOf(p);
  const titles = clips.map((c) => before(c, from));
  const placed = placeTitles(titles, to);
  const shy = shyOfReturn(titles, placed, to);
  const edits: Edit[] = [];
  const fitted: ID[] = [];
  clips.forEach((c, i) => {
    const next = placed.get(c.id)!;
    const { clip: base, from: made } = titles[i];
    const was = placeOf(base);
    const other = !same(next, was);
    // Also one that is as it was made is noted where the way back would change it.
    const note =
      other || shy.has(c.id)
        ? [made.width, made.height, was.size, was.x, was.y, next.size, next.x, next.y]
        : null;
    if (other) fitted.push(c.id);
    if (same(next, placeOf(c)) && !note && !c.text!.fitted) return;
    const text: TextProps = { ...c.text!, size: next.size, fitted: note };
    edits.push({
      op: 'updateClip',
      id: c.id,
      patch: { ...(next.x !== c.x && { x: next.x }), ...(next.y !== c.y && { y: next.y }), text },
    });
  });
  return { edits, fitted };
}

/**
 * The edits that give the project the frame `to`, for one step, and how many titles and captions
 * were made to fit. Null when it has that frame already. When only the size changes and not the shape, everything
 * stands where it stood, because it all counts in shares of the frame.
 *
 * `from` is the frame the titles stand in, when that is another one than the project's: a number
 * that is being dragged writes the size alone, step by step, and the titles once at its end.
 */
export function frameEdits(
  p: Project,
  to: FrameShape,
  from: FrameShape = frameOf(p),
): (Omit<ShapeNews, 'bars'> & { edits: Edit[] }) | null {
  const now = frameOf(p);
  const { width, height } = to;
  const edits: Edit[] =
    now.width === width && now.height === height ? [] : [{ op: 'settings', patch: { width, height } }];
  if (alike(from, to, 0.001)) return edits.length ? { edits, titles: 0, captions: 0 } : null;
  const { edits: texts, fitted } = titleEdits(p, to, from);
  const all = captionsOf(p);
  const captions = fitted.filter((id) => all.has(id)).length;
  return {
    edits: [...edits, ...texts, ...overlayEdits(p, to, from)],
    titles: fitted.length - captions,
    captions,
  };
}

// ─────────────────────────────────────────────────── clips that leave bars ──

/** What a clip is animated by or set to when it no longer stands as it came in. */
const STANDING = ['x', 'y', 'scaleX', 'scaleY', 'rotation', 'cropL', 'cropT', 'cropR', 'cropB'] as const;

const asItCameIn = (c: Clip): boolean =>
  c.blend === 'normal' &&
  STANDING.every(
    (path) =>
      !c.keyframes[path]?.length &&
      (path === 'scaleX' || path === 'scaleY' ? Math.abs(c[path]) === 1 : !c[path]),
  );

const PICTURES = new Set<Clip['type']>(['video', 'image', 'solid']);

/**
 * The clips of every timeline whose way to fit leaves part of the frame free, or would with one of
 * the ways `fits`: videos and pictures that stand as they came in and have another shape than the
 * frame. One that lies over another picture is a logo or a picture in the picture, and is not among
 * them: filling the frame with it would cover the film.
 */
export function barsIn(p: Project, fits: readonly FitMode[] = ['contain']): ID[] {
  const frame = frameOf(p);
  const out: ID[] = [];
  for (const seq of Object.values(everySequence(p))) {
    const shown = tracksOf(viewOf(p, seq.id)).video.filter((t) => !t.hidden);
    const below: Clip[] = [];
    const all = Object.values(seq.clips).filter((c) => c.enabled && PICTURES.has(c.type));
    for (const track of shown.sort((a, b) => a.order - b.order)) {
      const here = all.filter((c) => c.trackId === track.id).sort((a, b) => a.start - b.start);
      for (const c of here) {
        // What has no file, a compound clip or a solid colour, fills the frame by itself.
        const asset = c.assetId ? p.assets[c.assetId] : undefined;
        if (
          asset &&
          fits.includes(c.fit) &&
          asItCameIn(c) &&
          asset.width > 0 &&
          asset.height > 0 &&
          !alike(asset, frame, NEARLY) &&
          !below.some((b) => b.start < clipEnd(c) && clipEnd(b) > c.start)
        )
          out.push(c.id);
      }
      below.push(...here);
    }
  }
  return out;
}

/** The two ways to fill what a clip leaves free of the frame. */
export type Filling = 'cover' | 'blur';

/**
 * The clips "Fill the frame with all clips" and "Put all clips on a blurred copy" are for: those that
 * leave bars, and those that were given the other way before.
 */
export const fillable = (p: Project, fit: Filling): ID[] =>
  barsIn(p, ['contain', fit === 'cover' ? 'blur' : 'cover']);

/**
 * The edits that give clips, on whichever timeline, another way to fit. `clips` is how many of them
 * fit that way then, and `locked` how many are left as they are because their track is locked. One
 * that is stretched or shown at its own size is not touched: somebody has chosen that.
 */
export function fitEdits(
  p: Project,
  ids: readonly ID[],
  fit: Extract<FitMode, 'contain' | Filling>,
): { edits: Edit[]; clips: number; locked: number } {
  const edits: Edit[] = [];
  let clips = 0;
  let locked = 0;
  for (const seq of Object.values(everySequence(p)))
    for (const id of ids) {
      const c = Object.hasOwn(seq.clips, id) ? seq.clips[id] : undefined;
      if (!c || !['contain', 'cover', 'blur'].includes(c.fit)) continue;
      if (c.fit === fit) clips++;
      else if (seq.tracks[c.trackId]?.locked) locked++;
      else {
        clips++;
        edits.push({ op: 'updateClip', id, patch: { fit } });
      }
    }
  return { edits, clips, locked };
}

// ───────────────────────────────────────────────────── shapes by their name ──

const RATIOS: readonly (readonly [number, number])[] = [
  [16, 9],
  [9, 16],
  [1, 1],
  [4, 5],
  [5, 4],
  [4, 3],
  [3, 4],
  [3, 2],
  [2, 3],
];

/** The ratio people know a shape by, as `[16, 9]`, when it is one of the usual ones to within 1 %. */
const usual = (s: FrameShape): readonly [number, number] | undefined =>
  RATIOS.find(([width, height]) => alike(s, { width, height }, NEARLY));

/** What a shape is called: "16:9", or for one without a name "1.85:1" and "1:1.78". */
export function shapeName(s: FrameShape): string {
  const known = usual(s);
  if (known) return known.join(':');
  const to = (n: number): string => String(Math.round(n * 100) / 100);
  return s.width > s.height ? `${to(s.width / s.height)}:1` : `1:${to(s.height / s.width)}`;
}

/** The word for a shape: what somebody sees at once. */
export const shapeWord = (s: FrameShape): 'wide' | 'square' | 'upright' =>
  alike(s, { width: 1, height: 1 }, NEARLY) ? 'square' : s.width > s.height ? 'wide' : 'upright';

/** Sizes of a frame are even numbers, from 16 to 8192: video is encoded in pairs of pixels. */
const MOST = 8192;
const even = (n: number): number => Math.max(16, Math.min(MOST, Math.round(n / 2) * 2));

/**
 * The frame of the shape `width`:`height` for a project that has the frame `now`: the shorter side
 * stays as it is and the other follows, so that 4K remains 4K.
 */
export function reshaped(now: FrameShape, width: number, height: number): FrameShape {
  const short = Math.min(now.width, now.height, (MOST * Math.min(width, height)) / Math.max(width, height));
  const by = short / Math.min(width, height);
  return { width: even(width * by), height: even(height * by) };
}

/** The shapes there are commands for, by the end of the command's id (`frame-vertical`). */
export const SHAPES_TO_MAKE = {
  wide: [16, 9],
  vertical: [9, 16],
  square: [1, 1],
  portrait: [4, 5],
} as const satisfies Record<string, readonly [number, number]>;

// ──────────────────────────────────────────────────────────── the first clip ──

export interface ShapeOffer {
  /** What is so: "This clip is upright (9:16), the project is wide (16:9)." */
  text: string;
  /** What the button says that calls `setFrame` with `to`. */
  button: string;
  to: FrameShape;
}

const isShot = (c: Clip): boolean => (c.type === 'video' || c.type === 'image') && !isCompound(c);

/**
 * What to offer after clips have come in, or null: to give the project the shape of the first video or
 * picture it ever got. `was` is the project before they came, `now` the one they are in, and
 * `created` are their ids in the order they were made.
 */
export function offerShape(was: Project, now: Project, created: readonly ID[]): ShapeOffer | null {
  if (Object.values(everySequence(was)).some((s) => Object.values(s.clips).some(isShot))) return null;
  const clips = Object.values(everySequence(now));
  const first = created
    .map((id) => clips.find((s) => Object.hasOwn(s.clips, id))?.clips[id])
    .find((c): c is Clip => !!c && isShot(c));
  const asset = first?.assetId ? now.assets[first.assetId] : undefined;
  const frame = frameOf(now);
  if (!asset || !(asset.width > 0) || !(asset.height > 0) || alike(asset, frame, NEARLY)) return null;
  const [width, height] = usual(asset) ?? [asset.width, asset.height];
  const words = [shapeWord(asset), shapeWord(frame)];
  const call = (s: FrameShape, word: string): string =>
    word === 'square' ? word : words[0] === words[1] ? shapeName(s) : `${word} (${shapeName(s)})`;
  return {
    text: `This clip is ${call(asset, words[0])}, the project is ${call(frame, words[1])}.`,
    button: `Make the project ${words[0] === 'square' ? 'square' : shapeName(asset)}`,
    to: reshaped(frame, width, height),
  };
}

// ───────────────────────────────────────────────────────────── changing it ──

export interface ShapeNews {
  /** The clips that leave part of the new frame free, on every timeline of the project. */
  bars: ID[];
  /** How many titles were given another size or place, and how many captions. */
  titles: number;
  captions: number;
}

/** What is told after the frame got another shape: null when there is nothing to tell. */
export function shapeNotice({ bars, titles, captions }: ShapeNews): string | null {
  const said: string[] = [];
  if (bars.length)
    said.push(
      bars.length === 1
        ? '1 clip does not fill the new frame.'
        : `${bars.length} clips do not fill the new frame.`,
    );
  const fitted = titles + captions;
  if (fitted) said.push(`${textsSaid({ titles, captions })} ${fitted === 1 ? 'was' : 'were'} made to fit.`);
  return said.join(' ') || null;
}

/** The ways a picture can fit into the frame, in the words and the order they are offered in. */
export const FIT_NAMES: readonly { value: FitMode; label: string }[] = [
  { value: 'contain', label: 'Fit inside frame' },
  { value: 'cover', label: 'Fill frame (crop)' },
  { value: 'blur', label: 'Fit on a blurred copy' },
  { value: 'stretch', label: 'Stretch to frame' },
  { value: 'none', label: 'Original size' },
];

/** What is told once clips were given a way to fit: those that have it now, and those a lock kept as they were. */
export function filledNotice(fit: FitMode, clips: number, locked: number): string {
  const one = clips === 1;
  const now =
    fit === 'contain'
      ? one
        ? '1 clip now fits inside the frame.'
        : `${clips} clips now fit inside the frame.`
      : fit === 'cover'
        ? one
          ? '1 clip now fills the frame.'
          : `${clips} clips now fill the frame.`
        : fit === 'stretch'
          ? one
            ? '1 clip is now stretched to the frame.'
            : `${clips} clips are now stretched to the frame.`
          : fit === 'none'
            ? one
              ? '1 clip now has its original size.'
              : `${clips} clips now have their original size.`
            : one
              ? '1 clip is now on a blurred copy of itself.'
              : `${clips} clips are now on blurred copies of themselves.`;
  if (!locked) return now;
  const stay =
    locked === 1 ? 'on a locked track and stays as it is.' : 'on locked tracks and stay as they are.';
  if (!clips) return locked === 1 ? `1 clip is ${stay}` : `${locked} clips are ${stay}`;
  return `${now} ${locked} more ${locked === 1 ? 'is' : 'are'} ${stay}`;
}

/** The newest change of each project that waits for a typeface: an older one that is still waiting gives way. */
const waiting = new WeakMap<object, symbol>();
/** The longest a change waits for the typefaces of the titles, in milliseconds. */
const PATIENCE = 1000;

export interface FrameChange {
  /** Part of the step before it, as while a number is being dragged. */
  merge?: boolean;
  /** The frame the titles stand in, when the size has been written before them (see `frameEdits`). */
  from?: FrameShape;
}

/**
 * Give the project another frame, titles and all, as one step. It answers with what there is to
 * tell, or null when there is nothing: the shape is the same as before, nobody may edit here, or a
 * newer change has taken the place of this one.
 *
 * The titles are measured, so their typefaces have to be there. They nearly always are, and then all
 * of it is done before this returns; else it waits for them, a second at most.
 */
export async function setFrame(
  session: Pick<Session, 'store' | 'canEdit'>,
  to: FrameShape,
  { merge = false, from }: FrameChange = {},
): Promise<ShapeNews | null> {
  const { store } = session;
  const mine = Symbol('frame');
  waiting.set(store, mine);
  const fonts = titleFonts(titlesOf(store.root()).map((c) => c.text!));
  if (fonts) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([fonts, new Promise((done) => (timer = setTimeout(done, PATIENCE)))]);
    clearTimeout(timer);
    if (waiting.get(store) !== mine) return null;
  }
  if (!session.canEdit) return null;
  // Somebody may have edited meanwhile: planned is what the project is now.
  const was = store.root();
  const planned = frameEdits(was, to, from);
  if (!planned) return null;
  // Whatever was done during a wait is a step of its own, and this is none of it.
  if (planned.edits.length) store.commit(planned.edits, { merge: merge && !fonts });
  if (alike(from ?? frameOf(was), to, 0.001)) return null;
  return { bars: barsIn(store.root()), titles: planned.titles, captions: planned.captions };
}
