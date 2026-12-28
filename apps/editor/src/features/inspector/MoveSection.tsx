/**
 * The section "Arrange & Move" of videos and pictures: how several of them share the screen, and a slow
 * move over the whole of each. Every way is a drawing of what it does, and the one that is so already is
 * shown as chosen. What is done is in `state/zooms.ts`.
 */
import {
  arrangementOf,
  CORNERS,
  movesAlready,
  slowMoveAmong,
  type Arrangement,
  type Clip,
  type Corner,
  type SlowMove,
} from '@tandem/core';
import { ArrowLeftRight } from 'lucide-react';
import { useSessionMeta } from '../../session/hooks';
import {
  ARRANGED_NAMES,
  picturesNow,
  SLOW_NAMES,
  useArranging,
  waysFor,
  whyNotSo,
} from '../../state/arranging';
import { arrangeSelected, changePlaces, moveSlowly } from '../../state/seeCommands';
import { Button, Chips, offProps, Switch, tip } from '../../ui/core';
import { Row, Section } from './controls';
import { useLiveFact } from './live';
import './move.css';

const ARRANGED: Record<Arrangement, string> = {
  corner: 'Small in a corner, over what is there.',
  beside: 'Each has a part of the screen from left to right.',
  above: 'Each has a part of the screen from top to bottom.',
  four: 'Each has a quarter of the screen.',
  whole: 'Each over the whole screen.',
};

const CORNER_NAMES: Record<Corner, string> = {
  'top-left': 'Top left',
  'top-right': 'Top right',
  'bottom-left': 'Bottom left',
  'bottom-right': 'Bottom right',
};
const CORNERS_READ: Corner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

const SLOW: Record<SlowMove, string> = {
  in: 'It comes slowly closer, for as long as it is seen.',
  out: 'It goes slowly away, for as long as it is seen.',
  left: 'It slides slowly to the left.',
  right: 'It slides slowly to the right.',
  up: 'It slides slowly upwards.',
  down: 'It slides slowly downwards.',
};
const SLOW_MOVES: SlowMove[] = ['in', 'out', 'left', 'right', 'up', 'down'];

/** `clips` are the videos and pictures among what is selected. */
export function MoveSection({ clips }: { clips: Clip[] }) {
  const ids = clips.map((c) => c.id);
  const used = useArranging((s) => s.used);
  return (
    <Section
      id="arrange"
      title="Arrange & Move"
      // With one clip there is more to look at first. Several are selected to be put together.
      defaultCollapsed={clips.length < 2 && !used}
    >
      <ArrangeRows ids={ids} />
      <SlowRows clips={clips} />
    </Section>
  );
}

function ArrangeRows({ ids }: { ids: string[] }) {
  const meta = useSessionMeta();
  const now = useLiveFact((p) => arrangementOf(p, ids));
  // They are selected, so where the playhead stands makes no difference.
  const pictures = useLiveFact((p) => picturesNow(p, ids, 0, meta));
  const last = useArranging((s) => s.corner);
  const corner = now?.corner ?? last;
  return (
    <>
      <Row label="Arrange" name="arrange" stack>
        <Chips label="Arrange" className="ways ways--arrange">
          {waysFor(ids.length).map((how) => {
            const off = whyNotSo(pictures, how);
            return (
              <button
                key={how}
                type="button"
                className="way"
                aria-pressed={now?.how === how}
                {...(off
                  ? { ...tip(off, undefined, 'bottom', { why: true }), ...offProps(off) }
                  : { ...tip(ARRANGED[how]), onClick: () => arrangeSelected(how) })}
              >
                <Drawing how={how} corner={corner} count={ids.length} />
                {how === 'whole' ? 'Whole' : ARRANGED_NAMES[how]}
              </button>
            );
          })}
        </Chips>
      </Row>
      {now?.how === 'corner' && (
        <Row label="Corner" name="corner">
          <Chips label="Corner" className="corners">
            {CORNERS_READ.map((at) => (
              <button
                key={at}
                type="button"
                className="corners__at"
                aria-label={CORNER_NAMES[at]}
                aria-pressed={corner === at}
                onClick={() => arrangeSelected('corner', at)}
                {...tip(CORNER_NAMES[at])}
              >
                <Drawing how="corner" corner={at} count={2} />
              </button>
            ))}
          </Chips>
        </Row>
      )}
      {ids.length > 1 && now && now.how !== 'whole' && (
        <Button block size="sm" className="ways__change" icon={<ArrowLeftRight />} onClick={changePlaces}>
          Change places
        </Button>
      )}
    </>
  );
}

function SlowRows({ clips }: { clips: Clip[] }) {
  const ids = clips.map((c) => c.id);
  const turns = useArranging((s) => s.turns);
  const now = useLiveFact((p) => slowMoveAmong(p, ids));
  const still = !clips.some(movesAlready);
  const inTurns = now && clips.length > 1 ? now.turns : turns;
  return (
    <>
      <Row label="Slow move" name="slow" stack>
        <Chips label="Slow move" className="ways">
          <button
            type="button"
            className="way"
            aria-pressed={still}
            onClick={() => !still && moveSlowly(null)}
            {...tip(still ? 'Nothing moves.' : 'Takes every move off, a zoom as well.')}
          >
            <Scene kind={null} />
            Still
          </button>
          {SLOW_MOVES.map((kind) => (
            <button
              key={kind}
              type="button"
              className="way"
              aria-pressed={now?.kind === kind}
              onClick={() => now?.kind !== kind && moveSlowly(kind)}
              {...tip(SLOW[kind])}
            >
              <Scene kind={kind} />
              {SLOW_NAMES[kind]}
            </button>
          ))}
        </Chips>
      </Row>
      {clips.length > 1 && (
        <Row label="In turns">
          <Switch
            checked={inTurns}
            label="In turns"
            hint="Every second one goes the other way."
            onChange={(on) => {
              useArranging.setState({ turns: on });
              if (now) moveSlowly(now.kind);
            }}
          />
        </Row>
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────── drawings ──

const W = 48;
const H = 27;

/** The screen as it is shared: what lies large is darker than what is put somewhere. */
function Drawing({ how, corner, count }: { how: Arrangement; corner: Corner; count: number }) {
  const many = Math.min(Math.max(count, 2), 4);
  const parts: [number, number, number, number][] =
    how === 'beside'
      ? Array.from({ length: many }, (_, i) => [i / many, 0, 1 / many, 1])
      : how === 'above'
        ? Array.from({ length: many }, (_, i) => [0, i / many, 1, 1 / many])
        : how === 'four'
          ? [0, 1, 2, 3].map((i) => [(i % 2) / 2, Math.floor(i / 2) / 2, 0.5, 0.5])
          : how === 'corner'
            ? CORNERS.filter((c) => c === corner).map((c) => [
                c.endsWith('left') ? 0.07 : 0.55,
                c.startsWith('top') ? 0.1 : 0.52,
                0.38,
                0.38,
              ])
            : [[0, 0, 1, 1]];
  return (
    <svg className="way__screen" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      {parts.map(([x, y, w, h], i) => (
        <rect
          key={i}
          className="way__part"
          x={x * W + (how === 'corner' ? 0 : 0.75)}
          y={y * H + (how === 'corner' ? 0 : 0.75)}
          width={w * W - (how === 'corner' ? 0 : 1.5)}
          height={h * H - (how === 'corner' ? 0 : 1.5)}
          rx={1.5}
        />
      ))}
    </svg>
  );
}

const ARROWS: Record<SlowMove, string> = {
  in: 'M27.6 17.1 32 21.5M23 8.5V17.5M18.5 13H27.5M23 6.5A6.5 6.5 0 1 0 23 19.5 6.5 6.5 0 1 0 23 6.5',
  out: 'M27.6 17.1 32 21.5M18.5 13H27.5M23 6.5A6.5 6.5 0 1 0 23 19.5 6.5 6.5 0 1 0 23 6.5',
  left: 'M31 13.5H17M21 9.5 17 13.5 21 17.5',
  right: 'M17 13.5H31M27 9.5 31 13.5 27 17.5',
  up: 'M24 19V8M20 12 24 8 28 12',
  down: 'M24 8V19M20 15 24 19 28 15',
};

/** A little view that does what the move does while the pointer or the keyboard is on it. */
function Scene({ kind }: { kind: SlowMove | null }) {
  return (
    <svg
      className="way__screen way__scene"
      data-goes={kind ?? undefined}
      viewBox={`0 0 ${W} ${H}`}
      aria-hidden="true"
    >
      <g className="way__view">
        <circle cx="41" cy="7" r="2.8" />
        <path d="M-12 40V21L4 11 15 19 25 13 42 23 60 17V40Z" />
      </g>
      {kind && <path className="way__arrow" d={ARROWS[kind]} />}
    </svg>
  );
}
