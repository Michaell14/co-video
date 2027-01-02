/**
 * The line under the picture about captions that were laid under a voice (`state/captionBar.ts`). It goes
 * from one that may be in the wrong place to the next, or has somebody tap along with the film. While one
 * taps along the space bar, Backspace, Enter and Escape belong to it, and it says so.
 */
import { ChevronLeft, ChevronRight, Play, X } from 'lucide-react';
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { sequenceEnd, type Clip } from '@tandem/core';
import { usePlayer, usePlayerState, useProject } from '../../session/hooks';
import { captionsOn, closeCaptionBar, toCheck, useCaptionBar, type Tapping } from '../../state/captionBar';
import {
  captionIsRight,
  checkCaption,
  finishTapping,
  hearCaption,
  leaveTapping,
  tap,
  tapBack,
  tapSlowly,
} from '../../state/captionCommands';
import { cmd } from '../../state/commands';
import { useFollowFrame } from '../../state/followFrame';
import { isTyping } from '../../state/shortcuts';
import { useUI } from '../../state/ui';
import { useZoomFrame } from '../../state/zoomFrame';
import { Button, IconButton, Kbd, Switch } from '../../ui/core';
import { layerOpen, useKeepClear } from '../../ui/layers';
import { isPhone } from '../share/device';
import './captions.css';

export function CaptionBar() {
  const mode = useCaptionBar((now) => now.mode);
  const tapping = useCaptionBar((now) => now.tapping);
  // While a frame is drawn over the picture, its own line is what belongs under it. This one waits.
  const zooming = useZoomFrame((f) => f.open !== null);
  const following = useFollowFrame((f) => f.open !== null);
  if (mode === 'check') return zooming || following ? null : <CheckLine />;
  return mode === 'tap' && tapping ? <TapLine tapping={tapping} /> : null;
}

/** The words of a caption in one line, read from the side their own language is read from. */
const Said = ({ c }: { c: Clip }) => <bdi>{c.text!.content.trim().replace(/\s+/g, ' ')}</bdi>;

// ──────────────────────────────────────────────────────────── one by one ──

/** With more than this share of them in doubt it is quicker to tap along than to go from one to the next. */
const MANY = 1 / 3;

function CheckLine() {
  const p = useProject((now) => now);
  const { track, unsure, at } = useCaptionBar();
  const all = toCheck(p, { track, unsure });
  const total = track ? captionsOn(p, track).length : 0;
  const c = at ? p.clips[at] : undefined;
  const place = all.findIndex((one) => one.id === at);
  // Somebody else has taken away what there was to look at.
  const over = !total;
  const line = useRef<HTMLDivElement>(null);
  useKeepClear(line, !over);
  useEffect(() => {
    if (over) closeCaptionBar();
  }, [over]);
  if (over) return null;
  const why = c ? null : at ? GONE : NONE_YET;
  const many = all.length > 4 && all.length > total * MANY;
  const left = !all.length
    ? 'None is left to check.'
    : place < 0
      ? `${all.length} to check`
      : `${place + 1} of ${all.length} to check`;
  return (
    <div className="capbar capbar--check" role="group" aria-label="Check the captions" ref={line}>
      <div className="capbar__text">
        <p className="capbar__lead">
          <span role="status">{left}</span>
          {many && <span> · With so many it is quicker to tap along.</span>}
        </p>
        <p className="capbar__caption">{c?.text ? <Said c={c} /> : ' '}</p>
      </div>
      <div className="capbar__does">
        <IconButton
          label="Previous caption to check"
          off={all.length ? null : NONE_LEFT}
          onClick={() => checkCaption(-1)}
        >
          <ChevronLeft />
        </IconButton>
        <IconButton
          label="Next caption to check"
          off={all.length ? null : NONE_LEFT}
          onClick={() => checkCaption(1)}
        >
          <ChevronRight />
        </IconButton>
        <Button size="sm" icon={<Play />} off={why} onClick={hearCaption}>
          Hear it
        </Button>
        <Button size="sm" off={why} onClick={() => void cmd.captionBegins(at!)} {...HERE}>
          It begins here
        </Button>
        <Button size="sm" off={why} onClick={captionIsRight}>
          It is right
        </Button>
        <Button
          size="sm"
          variant={many ? 'primary' : 'default'}
          onClick={() => void cmd.tapCaptions(at ?? undefined)}
        >
          Tap along
        </Button>
        <IconButton label="Close" className="capbar__close" onClick={closeCaptionBar}>
          <X />
        </IconButton>
      </div>
    </div>
  );
}

const NONE_LEFT = 'None is left to check.';
const NONE_YET = 'Go to one of them first.';
const GONE = 'This caption is no longer there.';
const HERE = {
  'aria-description':
    'Put the playhead where the caption is to begin, or press this when you hear it. The captions after it are lined up anew.',
};

// ─────────────────────────────────────────────────────────── tapping along ──

const KEYS: Record<string, () => void> = {
  ' ': tap,
  Backspace: tapBack,
  Enter: finishTapping,
  Escape: leaveTapping,
};

/**
 * The keys belong to the line wherever the keyboard is, but not in a field, and not while it is behind a
 * window, a menu or the source monitor.
 */
function useTapKeys(line: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const does = (e: KeyboardEvent): (() => void) | null => {
      if (e.altKey || e.shiftKey || e.isComposing) return null;
      const { dialog, sourceAsset } = useUI.getState();
      if (isTyping(e.target) || dialog || sourceAsset || layerOpen()) return null;
      // Undo means the last press while there is one. It would take the captions away that are being tapped.
      if (e.ctrlKey || e.metaKey)
        return e.key.toLowerCase() === 'z' && useCaptionBar.getState().tapping?.presses.length
          ? tapBack
          : null;
      // Enter on one of its own buttons presses that one.
      if (e.key === 'Enter' && e.target instanceof HTMLButtonElement && line.current?.contains(e.target))
        return null;
      return KEYS[e.key] ?? null;
    };
    const down = (e: KeyboardEvent): void => {
      const run = does(e);
      if (!run) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) run();
    };
    // A button is pressed by letting go of the space bar.
    const up = (e: KeyboardEvent): void => {
      if (e.key === ' ' && does(e)) e.preventDefault();
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
    };
  }, [line]);
}

function TapLine({ tapping }: { tapping: Tapping }) {
  const line = useRef<HTMLDivElement>(null);
  const p = useProject((now) => now);
  const track = useCaptionBar((now) => now.track);
  const player = usePlayer();
  const { playing } = usePlayerState(player);
  useTapKeys(line);
  useKeepClear(line);
  const { along, presses, slow } = tapping;
  const next = along.next();
  const put = along.put();
  const last = put.at(-1);
  // Those before the first one that is tapped stay where they are, and are not counted.
  const all = track ? captionsOn(p, track) : [];
  const total =
    all.length -
    Math.max(
      0,
      all.findIndex((c) => c.id === (put[0] ?? next?.id)),
    );
  const before = last ? p.clips[last] : undefined;
  const phone = isPhone();
  const ended = !playing && !!player && player.getFrame() >= sequenceEnd(p) - 1;
  const lead: ReactNode = !next
    ? 'That was the last one.'
    : ended
      ? 'The film has ended.'
      : !playing
        ? phone
          ? 'Paused. Press the button to go on.'
          : 'Paused. Press the space bar to go on.'
        : phone
          ? 'Press the button when you hear:'
          : 'Press the space bar when you hear:';
  return (
    <div className="capbar capbar--tap" role="group" aria-label="Tap along" ref={line}>
      <div className="capbar__text">
        <p className="capbar__lead">
          <span>{lead}</span>
          <span className="capbar__count">
            {presses.length} of {total}
          </span>
        </p>
        <p className="capbar__next">{next ? <Said c={next} /> : 'Press Done to put the captions there.'}</p>
        <p className="capbar__last">
          {before?.text ? (
            <>
              Now: <Said c={before} />
            </>
          ) : (
            ' '
          )}
        </p>
      </div>
      <div className="capbar__does">
        <Button
          size="sm"
          variant={next && !ended ? 'primary' : 'default'}
          off={next && !ended ? null : NOTHING_NEXT}
          onClick={tap}
        >
          {playing || !next || ended ? 'It begins now' : 'Go on'} <Key keys="space" />
        </Button>
        <Button size="sm" off={presses.length ? null : NOT_YET} onClick={tapBack}>
          One back <Key keys="backspace" />
        </Button>
        <label className="capbar__slow">
          <Switch checked={slow} onChange={tapSlowly} label="Half speed" />
          <span aria-hidden>Half speed</span>
        </label>
        <Button
          size="sm"
          variant={next && !ended ? 'default' : 'primary'}
          off={presses.length ? null : NOT_YET}
          onClick={finishTapping}
        >
          Done <Key keys="enter" />
        </Button>
        <Button size="sm" variant="ghost" onClick={leaveTapping}>
          Cancel <Key keys="escape" />
        </Button>
      </div>
    </div>
  );
}

const NOT_YET = 'No caption has been tapped yet.';
const NOTHING_NEXT = 'There is nothing left to tap.';

/** The key that does the same. A phone has none. */
const Key = ({ keys }: { keys: string }) => (isPhone() ? null : <Kbd keys={keys} />);
