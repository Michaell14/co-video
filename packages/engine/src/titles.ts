/** Titles and the shape of the frame: how large a preset may be, and what a title becomes when the shape changes. */
import { hasKeyframes, IDENTITY_ANIM, visualStateAt, type Clip, type ID, type TextProps } from '@tandem/core';
import { layoutText, textMargin } from './generators';
import { growthOf, layerPoint, layoutLayer } from './gl/layout';

export interface FrameShape {
  width: number;
  height: number;
}

/** What a preset may take of the frame's width, and what a line is wrapped to when typing outgrows the frame. */
export const PRESET_SHARE = 0.86;
/** What is left free at each edge by a title that had to be moved or made smaller. */
const EDGE = 0.04;
/** Being outside by less than this is a matter of rounding. */
const SLACK = 0.0005;

export const isTall = (s: FrameShape): boolean => s.height / s.width > 1.4;

/** Where the lower edge of captions stands, as a clip's `y`: in a tall frame above what phone apps lay over the picture. */
export const captionEdge = (s: FrameShape): number => (isTall(s) ? 0.3 : 0.42);

/**
 * How large letters are in a frame, against the share of its height they have in a wide one. The
 * size of a title counts from the height, and a tall frame has more of that than anybody's eye.
 */
export const letterShare = (s: FrameShape): number => (1 + Math.min(1, s.width / s.height)) / 2;

/** Sizes are kept to a thousandth of the height, which is what the inspector shows, and never rounded up. */
const down = (size: number): number => Math.max(0.001, Math.floor(size * 1000 + 1e-6) / 1000);

/** The largest size up to `size` with which `fits` holds. */
function largest(size: number, fits: (size: number) => boolean): number {
  if (fits(size)) return size;
  let lo = 0.001;
  let hi = size;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return down(lo);
}

/** Width of what is seen of a title, its box or its outline with it, as a share of the frame's width. */
export function seenWidth(t: TextProps, s: FrameShape): number {
  const l = layoutText(t, s.width, s.height);
  const { edgeX } = textMargin(t, s.height);
  return ((t.bg.enabled ? l.textWidth : Math.max(1, ...l.widths)) + 2 * edgeX) / s.width;
}

/** The text of a preset as it goes into a frame of this shape. In a wide one it is as it was made. */
export function presetText(t: TextProps, s: FrameShape): TextProps {
  const size = down(t.size * letterShare(s));
  if (t.boxWidth !== null) return { ...t, size };
  return { ...t, size: largest(size, (n) => seenWidth({ ...t, size: n }, s) <= PRESET_SHARE) };
}

/**
 * What typing `content` into a title does to it. A line that outgrows the frame is wrapped from
 * then on, within what the frame has on either side of where the title stands. A title that went
 * over the edge before was meant to.
 */
export function typed(
  clip: Clip,
  content: string,
  s: FrameShape,
): Pick<TextProps, 'content'> & Partial<TextProps> {
  const t = clip.text!;
  const scale = Math.max(0.01, Math.abs(clip.scaleX));
  const room = Math.min(PRESET_SHARE, (2 * (0.5 - EDGE - Math.abs(clip.x))) / scale);
  if (t.boxWidth !== null || room < 0.15 || hasKeyframes(clip, 'x') || hasKeyframes(clip, 'scaleX'))
    return { content };
  const most = room + 0.06;
  if (seenWidth(t, s) > most || seenWidth({ ...t, content }, s) <= most) return { content };
  return { content, boxWidth: Math.floor(room * 100) / 100 };
}

/**
 * The patch that lets a title grow upwards from its lower edge, or on both sides of its middle
 * again (`TextProps.grow`). It stays where it is seen: its `y`, and every keyframe of it, goes as far
 * the one way as the drawing now puts it the other. Empty when the title is that way already.
 */
export function regrow(clip: Clip, grow: TextProps['grow'], s: FrameShape): Partial<Clip> {
  const t = clip.text;
  if (!t || t.grow === grow) return {};
  const { height } = layoutText(t, s.width, s.height);
  const up: Clip = { ...clip, text: { ...t, grow: 'up' } };
  const sign = grow === 'up' ? 1 : -1;
  const moved = (y: number, at: number): number =>
    y + (sign * growthOf(up, height, visualStateAt(clip, at).scaleY, s.height)) / s.height;
  const path = clip.keyframes.y;
  return {
    text: { ...t, grow },
    y: moved(clip.y, Math.floor(clip.duration / 2)),
    ...(path?.length && {
      keyframes: { ...clip.keyframes, y: path.map((k) => ({ ...k, v: moved(k.v, k.t) })) },
    }),
  };
}

interface Seen {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  lines: number;
}

/** The upright rectangle around what is seen of a title at frame `at` of the clip, as shares of the frame. */
export function titleSeen(clip: Clip, s: FrameShape, at: number): Seen {
  const t = clip.text!;
  const l = layoutText(t, s.width, s.height);
  const { edgeX, edgeY } = textMargin(t, s.height);
  const w = t.bg.enabled ? l.textWidth : Math.max(1, ...l.widths);
  const free = l.textWidth - w;
  const left = l.x + (t.bg.enabled || t.align === 'left' ? 0 : t.align === 'right' ? free : free / 2);
  // At rest: where a title lands counts, not how it comes in.
  const layer = { clip, v: visualStateAt(clip, at), anim: IDENTITY_ANIM };
  const box = layoutLayer(layer, l.width, l.height, s.width, s.height, 1);
  const u = [(left - edgeX) / l.width, (left + w + edgeX) / l.width];
  const v = [(l.y - edgeY) / l.height, (l.y + l.textHeight + edgeY) / l.height];
  const corners = [
    layerPoint(box, u[0], v[0]),
    layerPoint(box, u[1], v[0]),
    layerPoint(box, u[1], v[1]),
    layerPoint(box, u[0], v[1]),
  ];
  const xs = corners.map((q) => q[0] / s.width);
  const ys = corners.map((q) => q[1] / s.height);
  return {
    x0: Math.min(...xs),
    x1: Math.max(...xs),
    y0: Math.min(...ys),
    y1: Math.max(...ys),
    lines: l.lines.length,
  };
}

const inside = (r: Seen): boolean =>
  r.x0 >= -SLACK && r.y0 >= -SLACK && r.x1 <= 1 + SLACK && r.y1 <= 1 + SLACK;

const PLACED = ['x', 'y', 'scaleX', 'scaleY', 'rotation'];

/** The moments a title is looked at: its middle, and every keyframe of its place, size and angle. */
function moments(clip: Clip): number[] {
  const at = new Set([Math.floor(clip.duration / 2)]);
  for (const path of PLACED)
    for (const k of clip.keyframes[path] ?? []) if (k.t >= 0 && k.t < clip.duration) at.add(Math.round(k.t));
  return [...at];
}

/** Whether a title is inside a frame of this shape at any of the moments it is looked at. */
export const fitsIn = (clip: Clip, s: FrameShape): boolean =>
  moments(clip).some((f) => inside(titleSeen(clip, s, f)));

/** A title, and the shape of the frame it was made or last arranged in. */
export interface TitleIn {
  clip: Clip;
  from: FrameShape;
}

export type TitlePlace = { size: number; x: number; y: number };

/**
 * Where the titles go when the frame becomes `to`: the size and the place of each, the same as
 * before for one that need not change. Only titles that were inside the frame and would not be any
 * longer are touched, and captions that stand on the safe edge of the old frame.
 *
 * Titles of one track that look alike are taken together, so that captions keep one size among them.
 */
export function placeTitles(titles: readonly TitleIn[], to: FrameShape): Map<ID, TitlePlace> {
  const placed = new Map<ID, TitlePlace>();
  const groups = new Map<string, TitleIn[]>();
  for (const title of titles) {
    const { clip, from } = title;
    const t = clip.text;
    if (clip.type !== 'text' || !t) continue;
    placed.set(clip.id, { size: t.size, x: clip.x, y: clip.y });
    if (!t.content.trim()) continue;
    const key = JSON.stringify([
      clip.trackId,
      from.width,
      from.height,
      t.font,
      t.weight,
      t.italic,
      t.size,
      t.boxWidth,
    ]);
    groups.set(key, [...(groups.get(key) ?? []), title]);
  }
  for (const group of groups.values()) {
    const { from, clip: one } = group[0];
    const ratio = Math.min(1, letterShare(to) / letterShare(from));
    // The moments at which each of them was inside. One that never was asks for nothing.
    const were = group.map(({ clip }) => ({
      clip,
      at: moments(clip).filter((f) => inside(titleSeen(clip, from, f))),
    }));
    const sized = (clip: Clip, size: number): Clip => ({ ...clip, text: { ...clip.text!, size } });
    const lost = were.some(({ clip, at }) =>
      at.some((f) => {
        const now = titleSeen(clip, to, f);
        const was = titleSeen(clip, from, f);
        // One line that kept to what a preset may take is to do so again. One that was wider was meant to be.
        const wide = (r: Seen): boolean => clip.text!.boxWidth === null && r.x1 - r.x0 > PRESET_SHARE + SLACK;
        return !inside(now) || (wide(now) && !wide(was)) || (ratio < 1 && now.lines > was.lines);
      }),
    );
    const room = 1 - 2 * EDGE;
    const size = lost
      ? largest(down(one.text!.size * ratio), (n) =>
          were.every(({ clip, at }) =>
            at.every((f) => {
              const r = titleSeen(sized(clip, n), to, f);
              return r.x1 - r.x0 <= room && r.y1 - r.y0 <= room;
            }),
          ),
        )
      : one.text!.size;
    for (const { clip } of group) {
      const now = sized(clip, size);
      // Captions stand on the safe edge of the frame they are in.
      if (clip.text!.grow === 'up' && !hasKeyframes(clip, 'y') && Math.abs(clip.y - captionEdge(from)) < 1e-6)
        now.y = captionEdge(to);
      const at = lost ? (were.find((g) => g.clip === clip)?.at ?? []) : [];
      for (const [axis, a, b] of [
        ['x', 'x0', 'x1'],
        ['y', 'y0', 'y1'],
      ] as const) {
        // What moves by keyframes goes where they say.
        if (hasKeyframes(clip, axis)) continue;
        let d = 0;
        for (const f of at) {
          const r = titleSeen(now, to, f);
          if (r[a] < -SLACK) d = Math.max(d, EDGE - r[a]);
          else if (r[b] > 1 + SLACK) d = Math.min(d, 1 - EDGE - r[b]);
        }
        if (d) now[axis] = Math.round((now[axis] + d) * 1000) / 1000;
      }
      placed.set(clip.id, { size, x: now.x, y: now.y });
    }
  }
  return placed;
}
