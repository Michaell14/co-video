/**
 * Having something follow a thing in the video, in the section of what is to go along: a title or a picture
 * as a whole, the mask of a clip, an area that is hidden in it. Under it stand the places that are to be
 * looked at afterwards, one after the other: where the way was guessed, and where nothing followed.
 */
import { ChevronLeft, ChevronRight, TriangleAlert } from 'lucide-react';
import type { Clip, FollowGoal } from '@tandem/core';
import { useProject, useThrottledFrame } from '../../session/hooks';
import { useTapping } from '../../state/captionBar';
import {
  follow,
  leaveFollow,
  placeBeside,
  rightHere,
  standStill,
  startFollow,
  stepTo,
} from '../../state/followCommands';
import {
  calledAs,
  doubtsFor,
  isOffered,
  keyOf,
  moves,
  useFollowFrame,
  videoFor,
  wayOf,
  type Place,
} from '../../state/followFrame';
import { useWork, useWorkHere, whyNoWork } from '../../state/working';
import { some } from '../../state/works';
import { Button, IconButton } from '../../ui/core';
import { handFocus } from '../../ui/layers';
import { Working } from '../../ui/Working';
import { isPhone } from '../share/device';
import { HowSwitches } from '../viewer/FollowFrame';
import './follow.css';

/** What the button is called. What covers something, or is cut out round it, goes by what lies under it. */
const DOES = { clip: 'Follow something…', mask: 'Follow what is in it', area: 'Follow what it covers' };
const GOES = 'It goes along to the end of the clip and back to its beginning.';

export function FollowRow({ clip, goal }: { clip: Clip; goal: FollowGoal }) {
  const p = useProject((now) => now);
  const at = useThrottledFrame(12);
  const { kind } = goal;
  const running = useFollowFrame((f) => f.running === keyOf(goal));
  const open = useFollowFrame((f) => kind === 'clip' && f.open?.id === goal.id);
  const cover = useFollowFrame((f) => f.cover);
  const tapping = useTapping();
  // While something else is under way the button says so.
  useWork();
  const offered = kind === 'clip' ? isOffered(p, clip) : clip.type === 'video' || clip.type === 'adjustment';
  const [x, y] = wayOf(goal).map((path) => clip.keyframes[path] ?? []);
  // What was moved by hand to one side only is no way that was followed.
  const goes = moves(clip, goal) && x.length === y.length;
  // The box needs room to be drawn. What goes along already can be looked through on a phone as well.
  const asks = offered && !(kind === 'clip' && isPhone());
  if (!asks && !goes) return null;
  return (
    <div className="follow">
      <div className="row follow__does" data-follow={kind} data-row={kind === 'clip' ? 'follow' : undefined}>
        {asks && (
          <Button
            size="sm"
            // It stays where it is while it works, and the keyboard with it.
            busy={running}
            off={
              open || running
                ? null
                : (videoFor(p, goal, at).why ?? (kind === 'clip' ? tapping : null) ?? whyNoWork())
            }
            aria-pressed={kind === 'clip' ? open : undefined}
            onClick={() =>
              open ? leaveFollow() : kind === 'clip' ? startFollow(goal.id) : void follow(goal)
            }
          >
            {DOES[kind]}
          </Button>
        )}
        {goes && !running && (
          <Button size="sm" variant="ghost" onClick={() => standStill(goal)}>
            Let it stand still
          </Button>
        )}
      </div>
      {running && <Following />}
      {asks && !running && kind !== 'clip' && (
        <HowSwitches how={cover} onChange={(next) => useFollowFrame.setState({ cover: next })} />
      )}
      {asks && !running && kind !== 'clip' && !goes && <p className="insp__line">{GOES}</p>}
      {!running && <Places clip={clip} goal={goal} at={at} />}
    </div>
  );
}

function Following() {
  const work = useWorkHere();
  return work && <Working work={work} />;
}

/** What is to be looked at, with the way from one place to the next. */
function Places({ clip, goal, at }: { clip: Clip; goal: FollowGoal; at: number }) {
  const places: Place[] = doubtsFor(clip, goal).map((doubt) => ({
    ...{ id: clip.id, doubt },
    ...{ from: clip.start + doubt.from, to: clip.start + doubt.to },
  }));
  if (!places.length) return null;
  const n = places.findIndex(({ from, to }) => from <= at && at < to);
  const here = places[n];
  const what = goal.kind === 'clip' ? calledAs(clip) : goal.kind;
  const step = (dir: 1 | -1) => () => stepTo(placeBeside(places, at, dir)!);
  const right = (e: { currentTarget: HTMLElement }): void => {
    const rest = places.filter((place) => place !== here);
    const next = placeBeside(rest, at, 1);
    if (next) stepTo(next);
    else {
      // The button goes with the last of them. The keyboard goes back to the one it all began with.
      const { parentElement } = e.currentTarget.closest('.follow__check')!;
      handFocus(e.currentTarget, () => parentElement?.querySelector<HTMLElement>('.follow__does button'));
    }
    rightHere(clip.id, here.doubt);
  };
  return (
    <div className="follow__check" role="group" aria-label="Places to check">
      <p className="insp__trouble" role="status">
        <TriangleAlert />
        <span>
          {here
            ? saidOf(goal, what, here.doubt.kind)
            : `${some(places.length, 'place', 'places')} to check. ${LOOK}`}
        </span>
      </p>
      <div className="follow__steps">
        {here && places.length > 1 && (
          <>
            <IconButton small label="Place before" onClick={step(-1)}>
              <ChevronLeft />
            </IconButton>
            <span className="mono">
              {n + 1} of {places.length}
            </span>
            <IconButton small label="Next place" onClick={step(1)}>
              <ChevronRight />
            </IconButton>
          </>
        )}
        {/* One button for both, so that the keyboard stays where it is from one press to the next. */}
        <Button size="sm" onClick={here ? right : step(1)}>
          {here ? 'It is right here' : 'Go there'}
        </Button>
      </div>
    </div>
  );
}

const LOOK = 'What it follows was hidden or lost there.';

/** What is the matter at a place, and what can be done about it. */
function saidOf(goal: FollowGoal, what: string, kind: 'guessed' | 'lost'): string {
  if (kind === 'guessed')
    return `What it follows was hidden here, so its way is guessed. If it is off, drag the ${what} to where it belongs.`;
  return `Nothing was followed here: the ${what} stays where it was. If the thing is seen here too, ${
    goal.kind === 'clip' ? '' : `drag the ${what} onto it and `
  }press “${DOES[goal.kind]}”.`;
}
