/**
 * The areas that are hidden in the selected clip, while their section in the inspector is open: the one
 * that is open there with handles, and the others as lines that can be pressed to take them instead.
 */
import { useMemo } from 'react';
import { fxPath, hasKeyframes, type ID } from '@tandem/core';
import { useLiveProject, useSession, useThrottledFrame } from '../../session/hooks';
import { hiddenAreas } from '../../state/hiding';
import { useHiddenInView, useMaskInView } from '../../state/maskInView';
import { beginGesture, localFrameOf, setClipValues } from '../../state/props';
import { areaSeen, areaWritten, fileBox } from './areaOnPicture';
import { BoxHandles } from './BoxHandles';
import { lineAround, type PictureBox, type Sides } from './boxOnPicture';
import { wrapDegrees } from './geometry';
import { useTakeable } from './MaskHandles';
import { boxOf } from './picking';
import { layerOf } from './selectedLayers';

/** As its settings in the inspector go: an area is never larger than the picture. */
const SIDES: Sides = [0.01, 1];

/** The clip whose hidden areas are taken by their handles now. The clip itself has none then, nor has its mask. */
export function useHiddenTaken(): ID | null {
  const clip = useHiddenInView((h) => h.clip);
  const masked = useMaskInView((m) => m.clip);
  const first = useHiddenInView((h) => h.first);
  return useTakeable(first || clip !== masked ? clip : null);
}

export function HiddenHandles({ scale, room }: { scale: number; room: { x: number; y: number } }) {
  const clip = useHiddenTaken();
  return clip && <Areas of={clip} scale={scale} room={room} />;
}

function Areas({ of, scale, room }: { of: ID; scale: number; room: { x: number; y: number } }) {
  const session = useSession();
  const project = useLiveProject((p) => p);
  const frame = useThrottledFrame(12);
  const open = useHiddenInView((h) => h.area);
  const shown = useMemo(() => {
    const layer = layerOf(project, frame, of);
    const box = layer && boxOf(project, layer);
    if (!box) return null;
    const { clip } = layer;
    const t = frame - clip.start;
    return {
      picture: fileBox(project, clip, box),
      areas: hiddenAreas(clip)
        .filter((fx) => fx.enabled)
        .map((fx) => ({ fx, box: areaSeen(project, clip, fx, t) })),
    };
  }, [project, frame, of]);
  if (!shown) return null;
  const { picture, areas } = shown;
  const taken = areas.find(({ fx }) => fx.id === open);
  const write = (id: ID, part: Partial<PictureBox>): void => {
    const p = session.store.get();
    const clip = p.clips[of];
    const fx = clip?.effects.find((e) => e.id === id);
    if (!fx) return;
    const t = localFrameOf(clip);
    const values: Record<string, number> = {};
    for (const [key, v] of Object.entries(areaWritten(p, clip, t, areaSeen(p, clip, fx, t), part))) {
      const path = fxPath(id, key);
      values[path] = key === 'turn' && !hasKeyframes(clip, path) ? wrapDegrees(v) : v;
    }
    setClipValues([of], values);
  };
  return (
    <>
      <svg
        className="boxhandles"
        viewBox={`0 0 ${project.settings.width} ${project.settings.height}`}
        // Which of them is taken is chosen in the inspector as well, where they have names.
        aria-hidden
      >
        {areas
          .filter((area) => area !== taken)
          .map(({ fx, box }) => (
            <polygon
              key={fx.id}
              className="gizmo__body boxhandles__other"
              data-area={fx.id}
              points={lineAround(picture, box, fx.params.shape === 'rect' ? 'rect' : 'ellipse')
                .map((p) => p.join(','))
                .join(' ')}
              strokeWidth={1.25}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                useHiddenInView.setState({ area: fx.id, first: true });
              }}
            />
          ))}
      </svg>
      {taken && (
        <BoxHandles
          key={taken.fx.id}
          label="Hidden area in the picture"
          of={of}
          picture={picture}
          film={project.settings}
          scale={scale}
          room={room}
          box={taken.box}
          shape={taken.fx.params.shape === 'rect' ? 'rect' : 'ellipse'}
          sides={SIDES}
          onStart={beginGesture}
          onChange={(part) => write(taken.fx.id, part)}
          onGiveUp={() => void session.store.undo({ only: true })}
        />
      )}
    </>
  );
}
