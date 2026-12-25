import { useEffect, useRef, useState } from 'react';
import {
  connectOwnServer,
  wouldReplace,
  type ConnectOutcome,
  type ConnectTarget,
} from '../../session/ownServer';
import { isLocalAddress } from '../../session/localNetwork';
import { confirm } from '../../ui/confirm';

/**
 * How far connecting to the person's own computer has come: not begun, waiting for the computer
 * (`trying`), waiting for the person to answer the browser's question (`asking`), or over.
 */
export type Connecting = { step: 'before' | 'trying' | 'asking' } | ConnectOutcome;

/** The place at `base` in a sentence: this computer, or the name its address has on the internet. */
const placeAt = (base: string): string => {
  if (!base) return location.host;
  const { host, port } = new URL(base);
  return isLocalAddress(base) ? `this computer (port ${port})` : host;
};

/**
 * Connecting, for a screen that has a button for it. Whoever has another computer connected already
 * is asked first whether this one is to take its place, with the names of both.
 */
export function useConnecting(): {
  state: Connecting;
  connect: (target: ConnectTarget) => Promise<void>;
  /** Give up waiting, or start over: it is as if nothing had been pressed. */
  reset: () => void;
} {
  const [state, setState] = useState<Connecting>({ step: 'before' });
  const under = useRef<AbortController | null>(null);
  useEffect(() => () => under.current?.abort(), []);

  const reset = (): void => {
    under.current?.abort();
    under.current = null;
    setState({ step: 'before' });
  };

  const connect = async (target: ConnectTarget): Promise<void> => {
    under.current?.abort();
    const giveUp = (under.current = new AbortController());
    const other = wouldReplace(target);
    if (other) {
      const sure = await confirm({
        title: `Share from ${placeAt(target.base)} from now on?`,
        message:
          `This browser shares from ${placeAt(other.base)} now. New projects would be shared from ` +
          `${placeAt(target.base)} instead. What you shared before stays where it is.`,
        confirmLabel: 'Share from there',
        signal: giveUp.signal,
      });
      if (!sure || giveUp.signal.aborted) return;
    }
    setState({ step: 'trying' });
    const outcome = await connectOwnServer(target, {
      cancel: giveUp.signal,
      replace: other !== null,
      onQuestion: (asked) => !giveUp.signal.aborted && setState({ step: asked ? 'asking' : 'trying' }),
    });
    if (giveUp.signal.aborted) return;
    // Another tab has connected one meanwhile: that is a question again.
    if (outcome.step === 'replaces') return connect(target);
    setState(outcome);
  };

  return { state, connect, reset };
}
