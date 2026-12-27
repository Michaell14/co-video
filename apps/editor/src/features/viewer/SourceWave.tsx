/** A sound file in the source monitor: its waveform from end to end, with the playhead over it. */
import { AudioLines } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { sequenceEnd, type Asset } from '@tandem/core';
import type { Player } from '@tandem/engine';
import type { Session } from '../../session/session';

/** Pixels from the start of one bar to that of the next, and how wide it is. */
const STEP = 3;
const BAR = 2;

export function SourceWave({ session, player, asset }: { session: Session; player: Player; asset: Asset }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const [read, setRead] = useState(false);
  const { id, duration } = asset;

  useEffect(() => {
    const el = canvas.current!;
    const { wave } = session.thumbs;
    const draw = () => {
      const w = wave.get(id, duration);
      const dpr = window.devicePixelRatio || 1;
      const { clientWidth: width, clientHeight: height } = el;
      el.width = Math.round(width * dpr);
      el.height = Math.round(height * dpr);
      const ctx = el.getContext('2d');
      if (!ctx || !w || !width) return;
      setRead(w.loaded > 0 || w.done);
      ctx.scale(dpr, dpr);
      ctx.fillStyle = getComputedStyle(el).color;
      const per = (duration * w.perSecond) / width;
      for (let x = 0; x < width; x += STEP) {
        let peak = 0;
        const to = Math.min(w.peaks.length, Math.ceil((x + STEP) * per));
        for (let i = Math.floor(x * per); i < to; i++) peak = Math.max(peak, w.peaks[i]);
        // As on the timeline: quiet speech is to be seen beside a loud word.
        const h = Math.max(1, Math.min(1, Math.sqrt(peak)) * height);
        ctx.fillRect(x, (height - h) / 2, BAR, h);
      }
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(el);
    const off = wave.subscribe(draw);
    return () => {
      ro.disconnect();
      off();
    };
  }, [session, id, duration]);

  useEffect(() => {
    const place = () => {
      // As in the scrubber: it hears once more of a player that is closing.
      if (!head.current) return;
      const frame = Math.floor(player.getFrame() + 1e-6);
      const frames = Math.max(1, sequenceEnd(player.getProject()));
      head.current.style.transform = `translateX(${(frame / frames) * 100}%)`;
    };
    place();
    return player.onFrame(place);
  }, [player]);

  return (
    <div className="source__sound" data-read={read || undefined}>
      <canvas ref={canvas} />
      <div ref={head} className="source__sound-head" />
      {!read && <AudioLines />}
    </div>
  );
}
