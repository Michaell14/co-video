/**
 * Work that takes a while (`state/working.ts`) in the bar over the timeline: between the tools and the zoom
 * it lies over nothing. Where a panel shows it, it is not here, and where the bar has no room for it, or is
 * not there, it is a notice.
 */
import { useLayoutEffect, useRef } from 'react';
import { holdInBar, useWorkOutside, type Work } from '../../state/working';
import { Working } from '../../ui/Working';

/** `goes` is the stage at which the bar gives it up (`ui/bar.ts`). */
export function WorkInBar({ goes }: { goes: number }) {
  const work = useWorkOutside();
  return work && <Line goes={goes} work={work} />;
}

function Line({ goes, work }: { goes: number; work: Work }) {
  const line = useRef<HTMLDivElement>(null);
  // The bar takes it out by its style sheet, and what is out has no box. Nothing in the bar hangs on the
  // answer, so the two cannot send each other round and round.
  useLayoutEffect(() => {
    const look = (): void => holdInBar(!!line.current?.getClientRects().length);
    look();
    const observer = new ResizeObserver(look);
    observer.observe(line.current!);
    return () => {
      observer.disconnect();
      holdInBar(false);
    };
  }, []);
  return (
    <div className="tl__work" data-goes={goes} ref={line}>
      <Working work={work} />
    </div>
  );
}
