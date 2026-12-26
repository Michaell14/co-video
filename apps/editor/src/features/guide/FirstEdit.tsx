/** The row that takes somebody through a first edit, for as long as their first project is new to them. */
import { Check, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { clipEnd, sequenceEnd, type Asset, type Project } from '@tandem/core';
import { usePlayer, useProject, useSession } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { useUI } from '../../state/ui';
import { Button, tip } from '../../ui/core';
import { handFocus } from '../../ui/layers';
import { cutBetween, shownBy } from './noticed';
import { onboarding, STEPS, type Step } from './onboarding';
import { openGuide } from './state';

const LABEL: Record<Step, string> = {
  add: 'Add a video',
  place: 'Drag it to the timeline',
  play: 'Play',
  cut: 'Split or trim',
  export: 'Export',
  friends: 'Edit with friends',
};

const HOW: Record<Step, string> = {
  add: 'Choose videos, pictures or sound from this computer.',
  place: 'Press the + on a file, or drag it to the beginning of the timeline.',
  play: 'Press Space, or the round button under the picture.',
  cut: 'Press S to cut at the green line, or drag either end of a clip.',
  export: 'Press Export at the top right. It makes a video file.',
  friends: 'Press Share at the top right. Friends only open a link.',
};

/** The file the second step is about: the newest one that can go on the timeline, a video if there is one. */
function fileToPlace(p: Project): Asset | undefined {
  const files = Object.values(p.assets)
    .filter((a) => a.kind !== 'lut')
    .sort((a, b) => b.createdAt - a.createdAt || a.name.localeCompare(b.name));
  return files.find((a) => a.kind === 'video') ?? files[0];
}

/** Ring a part of the window for a moment. It changes nothing in it and takes no press. */
function pointAt(selector: string): void {
  document.querySelector(selector)?.animate(
    [
      { outline: '2px solid var(--accent)', outlineOffset: '1px' },
      { outline: '2px solid var(--accent)', outlineOffset: '1px', offset: 0.7 },
      { outline: '2px solid transparent', outlineOffset: '1px' },
    ],
    1600,
  );
}

/**
 * Follow the project and its player, and tick off what is done in them. A project changes with every
 * movement of a drag, so what has been seen is not looked for again: once there is nothing left to
 * see, nothing is followed. Neither the player nor the project is ever asked by the frame.
 */
function useNoticing(done: readonly Step[]): void {
  const session = useSession();
  const player = usePlayer();
  const seen = useRef(done);
  seen.current = done;
  const edited = (['add', 'place', 'cut'] as const).every((step) => done.includes(step));
  const played = done.includes('play');
  const met = done.includes('friends');

  useEffect(() => {
    if (edited) return;
    const { store, id } = session;
    const note = (steps: Step[]): void => {
      const news = steps.filter((step) => !seen.current.includes(step));
      if (news.length) onboarding.did(id, ...news);
    };
    let before = store.get();
    note(shownBy(before));
    return store.subscribe(() => {
      const now = store.get();
      if (now === before) return;
      const cut = !seen.current.includes('cut') && cutBetween(before, now);
      before = now;
      note(cut ? [...shownBy(now), 'cut'] : shownBy(now));
    });
  }, [session, edited]);

  useEffect(() => {
    if (played) return;
    return player?.subscribe(() => {
      if (player.getState().playing && sequenceEnd(player.getProject()) > 0)
        onboarding.did(session.id, 'play');
    });
  }, [session, player, played]);

  // A link that was copied is not a friend yet. One who is here is.
  useEffect(() => {
    if (met) return;
    const look = (): void => {
      const me = session.getMeta().user.id;
      if (session.peers.get().some((p) => p.user.id !== me)) onboarding.did(session.id, 'friends');
    };
    look();
    return session.peers.subscribe(look);
  }, [session, met]);
}

export function FirstEdit({ done }: { done: readonly Step[] }) {
  const session = useSession();
  const hasMedia = useProject((p) => fileToPlace(p) !== undefined);
  const hasClips = useProject((p) => sequenceEnd(p) > 0);
  // The step the row explains: the next one, or one that was pressed, until something is done.
  const [chosen, setChosen] = useState<Step | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => setChosen(null), [done.length]);
  useNoticing(done);

  const next = STEPS.find((step) => !done.includes(step)) ?? null;
  const shown = chosen ?? next;

  /** Put the green line on a clip, unless it stands on one. */
  const lineOnClip = (): void => {
    const frame = session.player?.getFrame() ?? 0;
    const clips = Object.values(session.store.get().clips).sort((a, b) => a.start - b.start);
    if (clips.some((c) => c.start < frame && frame < clipEnd(c))) return;
    const clip = clips.find((c) => c.assetId) ?? clips[0];
    if (clip) cmd.seek(clip.start + Math.round(clip.duration / 2));
  };

  /** A step does what it says at once where a press can do it. Where it takes a hand it shows where. */
  const press = (step: Step): void => {
    setChosen(step);
    const { set } = useUI.getState();
    if (step === 'add') void cmd.importMedia();
    else if (step === 'friends') set({ dialog: 'share' });
    else if (step === 'place') {
      const file = fileToPlace(session.store.get());
      if (!file) return;
      set({ workspace: 'edit', libraryTab: 'media', revealAsset: { id: file.id, mark: true } });
      pointAt('.panel--timeline');
    } else if (!hasClips) return;
    else if (step === 'play') cmd.togglePlay();
    else if (step === 'export') set({ dialog: 'export' });
    else {
      lineOnClip();
      pointAt('.panel--timeline');
    }
  };

  const sample = async (): Promise<void> => {
    setLoading(true);
    await cmd.loadSample().finally(() => setLoading(false));
  };

  /**
   * A button that does a step for somebody goes with it. Whoever pressed it with the keyboard carries
   * on at the step that is next.
   */
  const goOn = (from: HTMLElement): void =>
    handFocus(from, () => document.querySelector<HTMLElement>('.first__step[aria-current]'));

  let how: string;
  let help: ReactNode = null;
  if (!shown) {
    how = 'That was all of it.';
    help = (
      <Button size="sm" onClick={() => openGuide('good-to-know')}>
        Good to know
      </Button>
    );
  } else if (shown === 'place' && !hasMedia) how = 'First add a video.';
  else if ((shown === 'play' || shown === 'cut' || shown === 'export') && !hasClips)
    how = 'First put a video on the timeline.';
  else {
    how = HOW[shown];
    if (shown === 'add' && !hasMedia)
      help = (
        <Button
          size="sm"
          icon={<Sparkles />}
          busy={loading}
          onClick={(e) => {
            goOn(e.currentTarget);
            void sample();
          }}
        >
          Use sample videos
        </Button>
      );
    else if (shown === 'place')
      help = (
        <Button
          size="sm"
          onClick={(e) => {
            goOn(e.currentTarget);
            const file = fileToPlace(session.store.get());
            if (file) cmd.addAsset(file);
          }}
        >
          Do it for me
        </Button>
      );
    else if (shown === 'cut')
      help = (
        <Button
          size="sm"
          onClick={(e) => {
            goOn(e.currentTarget);
            lineOnClip();
            cmd.split();
          }}
        >
          Do it for me
        </Button>
      );
  }

  return (
    <section className="guiderow" aria-label="First edit">
      <b className="guiderow__title">First edit</b>
      <ol className="first">
        {STEPS.map((step, i) => {
          const isDone = done.includes(step);
          return (
            <li key={step}>
              <button
                type="button"
                className="first__step"
                data-done={isDone || undefined}
                data-shown={step === shown || undefined}
                aria-current={step === next ? 'step' : undefined}
                onClick={() => press(step)}
                {...tip(HOW[step])}
              >
                <i aria-hidden>{isDone ? <Check /> : i + 1}</i>
                <span className="first__label">{LABEL[step]}</span>
                {isDone && <span className="sr-only"> (done)</span>}
              </button>
            </li>
          );
        })}
      </ol>
      <div className="guiderow__how">
        <span role="status">{how}</span>
        {help}
      </div>
      <Button
        size="sm"
        variant="ghost"
        onClick={(e) => {
          handFocus(e.currentTarget, () =>
            document.querySelector<HTMLElement>('.work [role="tab"][tabindex="0"]'),
          );
          onboarding.end('first');
        }}
      >
        Hide
      </Button>
    </section>
  );
}
