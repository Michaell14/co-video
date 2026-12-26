import { useEffect } from 'react';
import { Architecture } from './Architecture';
import { Color } from './Color';
import { Compare } from './Compare';
import { Editing } from './Editing';
import { Effects } from './Effects';
import { FinalCta } from './FinalCta';
import { Multiplayer } from './Multiplayer';
import { OpenSource } from './OpenSource';
import { Stats } from './Stats';

interface BelowFoldProps {
  /** Called once these sections are in the document. */
  onReady: () => void;
}

/**
 * Everything after the hero. Loaded as its own chunk once the hero is interactive, so the first
 * paint only pays for what is on screen.
 */
export default function BelowFold({ onReady }: BelowFoldProps) {
  useEffect(() => {
    onReady();
    // A deep link (/#color), or a link pressed in the first moment, could not be honoured before its
    // target existed. Going there again does all the browser does for a link: it scrolls, and the
    // next Tab goes on from there.
    const { hash } = window.location;
    if (hash.length > 1) window.location.replace(hash);
  }, [onReady]);

  return (
    <>
      <Stats />
      <Multiplayer />
      <Editing />
      <Effects />
      <Color />
      <Architecture />
      <OpenSource />
      <Compare />
      <FinalCta />
    </>
  );
}
