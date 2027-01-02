/** The mask of the selected clip in the picture, with handles, while its section in the inspector is open. */
import { useMemo, useSyncExternalStore } from 'react';
import { hasKeyframes, maskPath, type ID } from '@tandem/core';
import { fontEpoch, onFontsLoaded } from '@tandem/engine';
import {
  useLiveProject,
  usePlayerState,
  useProject,
  useSession,
  useThrottledFrame,
} from '../../session/hooks';
import { useHiddenInView, useMaskInView } from '../../state/maskInView';
import { beginGesture, setClipValues } from '../../state/props';
import { useUI } from '../../state/ui';
import { useCanEdit } from '../timeline/access';
import { BoxHandles } from './BoxHandles';
import type { PictureBox } from './boxOnPicture';
import { wrapDegrees } from './geometry';
import { boxOf } from './picking';
import { layerOf } from './selectedLayers';

/**
 * The clip whose mask is taken by its handles now. The clip itself has none then: two boxes with handles
 * on one picture, and nobody knows which one a press is for.
 */
export function useMasked(): ID | null {
  const masked = useMaskInView((m) => m.clip);
  // An area that is hidden in the same clip has them instead where it was taken last.
  const other = useHiddenInView((h) => h.first && h.clip !== null && h.clip === masked);
  const clip = useTakeable(other ? null : masked);
  const has = useProject((p) => {
    const c = clip ? p.clips[clip] : undefined;
    return !!c?.mask;
  });
  return has ? clip : null;
}

/**
 * `clip`, as long as something that lies on its picture can be taken by handles. One on a locked track is
 * not to be touched, and one that is typed into has its text there instead.
 */
export function useTakeable(clip: ID | null): ID | null {
  const free = useProject((p) => !!clip && !!p.clips[clip] && !p.tracks[p.clips[clip].trackId]?.locked);
  const there = useUI(
    (s) =>
      !!clip &&
      s.workspace === 'edit' &&
      s.sourceAsset === null &&
      s.typing?.clip !== clip &&
      s.selection.includes(clip),
  );
  const { playing } = usePlayerState();
  const editable = useCanEdit();
  return free && there && editable && !playing ? clip : null;
}

export function MaskHandles({ scale, room }: { scale: number; room: { x: number; y: number } }) {
  const clip = useMasked();
  return clip && <Handles of={clip} scale={scale} room={room} />;
}

const PATHS = {
  x: maskPath('x'),
  y: maskPath('y'),
  w: maskPath('w'),
  h: maskPath('h'),
  turn: maskPath('rotation'),
} satisfies Record<keyof PictureBox, string>;

function Handles({ of, scale, room }: { of: ID; scale: number; room: { x: number; y: number } }) {
  const session = useSession();
  const project = useLiveProject((p) => p);
  const frame = useThrottledFrame(12);
  // A title is as large as its fonts make it, and those can arrive later.
  const fonts = useSyncExternalStore(onFontsLoaded, fontEpoch);
  const shown = useMemo(() => {
    const layer = layerOf(project, frame, of);
    const picture = layer && boxOf(project, layer);
    return picture && layer.mask && { picture, mask: layer.mask };
  }, [project, frame, of, fonts]);
  if (!shown) return null;
  const { mask, picture } = shown;
  const write = (part: Partial<PictureBox>): void => {
    const values: Record<string, number> = {};
    for (const [key, v] of Object.entries(part)) values[PATHS[key as keyof PictureBox]] = v;
    // Between keyframes the number of turns is part of the way. A mask that stands still looks the same
    // however it is counted, so it keeps to what the inspector offers.
    const c = session.store.get().clips[of];
    if (part.turn !== undefined && c && !hasKeyframes(c, PATHS.turn))
      values[PATHS.turn] = wrapDegrees(part.turn);
    setClipValues([of], values);
  };
  return (
    <BoxHandles
      label="Mask in the picture"
      of={of}
      picture={picture}
      film={project.settings}
      scale={scale}
      room={room}
      box={{ x: mask.x, y: mask.y, w: mask.w, h: mask.h, turn: mask.rotation }}
      shape={mask.type}
      radius={mask.radius}
      onStart={beginGesture}
      onChange={write}
      onGiveUp={() => void session.store.undo({ only: true })}
    />
  );
}
