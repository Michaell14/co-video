/**
 * The volume line of a track, drawn over the clips of its lane and through the gaps between them. It
 * is a drawing of its own above the lane: dragging a point changes it and paints no waveform again.
 * It takes no pointer. The lanes do, and ask `trackLine.ts` what of it is under one.
 */
import { memo } from 'react';
import type { TrackKey } from '@tandem/core';
import { clipBody, LEVEL_MIN_H, levelY } from './levelLine';
import { linePath } from './trackLine';
import './track-line.css';

const POINT_R = 3.5;

interface VolumeLineProps {
  volumeKeys: TrackKey[] | null;
  volume: number;
  width: number;
  height: number;
  scrollX: number;
  ppf: number;
  fps: number;
  /** The second of the point that is selected. */
  selected: number | null;
}

export const VolumeLine = memo(function VolumeLine(props: VolumeLineProps) {
  const { volumeKeys, volume, width, height, scrollX, ppf, fps, selected } = props;
  const body = clipBody(height);
  // As with the line of a clip: in a lane this low it would say nothing.
  if (body.height < LEVEL_MIN_H || width <= 0) return null;
  const d = linePath({ volumeKeys, volume }, body, { ppf, fps, scrollX, width });
  return (
    <svg className="track-line" width={width} height={height} aria-hidden="true">
      <path className="track-line__edge" d={d} />
      <path className="track-line__line" d={d} />
      {(volumeKeys ?? []).map((k) => {
        const x = k.t * fps * ppf - scrollX;
        if (x < -POINT_R * 2 || x > width + POINT_R * 2) return null;
        return (
          <circle
            key={k.t}
            className="track-line__point"
            data-selected={k.t === selected || undefined}
            cx={x}
            cy={levelY(k.v, body)}
            r={k.t === selected ? POINT_R + 1 : POINT_R}
          />
        );
      })}
    </svg>
  );
});
