/** What a change of the frame has left to do, told in the project's settings, where it was changed. */
import { useEffect, useRef, useState } from 'react';
import type { FrameShape } from '@tandem/engine';
import { useProject, useSession } from '../../session/hooks';
import { fillWith, FILLINGS } from '../../state/pictureCommands';
import {
  filledNotice,
  fitEdits,
  frameOf,
  setFrame,
  shapeNotice,
  type Filling,
  type FrameChange,
  type ShapeNews,
} from '../../state/shape';
import { Button, tip } from '../../ui/core';

interface Told {
  news: ShapeNews;
  /** The frame it speaks of. */
  frame: FrameShape;
  /** Which change it was. */
  nth: number;
}

/** Changes the frame of the project, and keeps what there is to tell of the last change. */
export function useReshape(): {
  reshape: (to: FrameShape, change?: FrameChange) => void;
  notice: Told | null;
} {
  const session = useSession();
  const [told, setTold] = useState<Told | null>(null);
  const nth = useRef(0);
  const { width, height } = useProject((p) => p.settings);
  const reshape = (to: FrameShape, change?: FrameChange): void => {
    const mine = ++nth.current;
    void setFrame(session, to, change).then((news) => {
      const now = frameOf(session.store.root());
      if (mine !== nth.current || now.width !== to.width || now.height !== to.height) return;
      setTold(news && { news, frame: to, nth: mine });
    });
  };
  // Somebody has taken the change back, or made another one: there is nothing to say of it any more.
  const holds = told && told.frame.width === width && told.frame.height === height;
  return { reshape, notice: holds ? told : null };
}

/**
 * How many clips do not fill the new frame, how many titles were made to fit, and two ways to fill
 * it. The two are a choice: the other can be pressed after the one, and works on the same clips.
 */
export function ShapeNotice({ told }: { told: Told | null }) {
  const session = useSession();
  const p = useProject((p) => p);
  const [pressed, setPressed] = useState<{ nth: number; fit: Filling } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const nth = told?.nth;
  // In a small window it comes in under the edge of the panel, where nobody would look for it.
  useEffect(() => {
    if (nth !== undefined) box.current?.scrollIntoView({ block: 'nearest' });
  }, [nth]);
  const news = told?.news;
  // What was chosen counts for as long as it is so: a step back returns the question.
  const chosen = pressed?.nth === nth ? pressed?.fit : undefined;
  const held = news && chosen && fitEdits(p, news.bars, chosen);
  const done = held && !held.edits.length ? held : null;
  const text = !news
    ? null
    : chosen && done
      ? filledNotice(chosen, done.clips, done.locked)
      : shapeNotice(news);
  return (
    <>
      {/* It is there before there is anything to say, or a screen reader would not notice the change. */}
      <span className="sr-only" role="status">
        {text}
      </span>
      {told && news && text && (
        <div className="form__notice" ref={box}>
          <span aria-hidden>{text}</span>
          {news.bars.length > 0 && (
            <div className="form__choices">
              {FILLINGS.map(({ fit, label, tip: about }) => (
                <Button
                  key={fit}
                  size="sm"
                  aria-pressed={!!done && chosen === fit}
                  aria-description={about}
                  {...tip(about)}
                  onClick={() => {
                    fillWith(session, news.bars, fit);
                    setPressed({ nth: told.nth, fit });
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}
