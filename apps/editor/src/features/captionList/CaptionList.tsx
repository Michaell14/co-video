/**
 * All captions of a track as one text to be read, corrected, split and joined: a line for each, with its
 * time. The line that has the keyboard is selected, and the playhead goes to it. Whatever is typed is
 * in the film at once, a word at a time in the history.
 */
import { ArrowLeft, Lock, MoreHorizontal } from 'lucide-react';
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { clipAt, clipEnd, closedOff, formatClock, fpsOf, trackLabel, type Clip, type ID } from '@tandem/core';
import { typed } from '@tandem/engine';
import { usePlayer, useProject, useSession } from '../../session/hooks';
import { captionsOf, captionTracks, useCaptionList } from '../../state/captionList';
import { cmd, LOCKED_TRACK } from '../../state/commands';
import { eventKeys } from '../../state/keys';
import { beginGesture, commit, patchClips } from '../../state/props';
import { frameOf } from '../../state/shape';
import { joinCaptionsIn, splitCaptionIn, type CaptionTyped } from '../../state/spokenWords';
import { whyTitleWent } from '../../state/titleLost';
import { useUI } from '../../state/ui';
import { FIRST_ALREADY } from '../../state/why';
import { Button, cx, Kbd, MenuButton, Select, toast, type MenuEntry } from '../../ui/core';
import { spendKeys } from '../../ui/layers';
import { whenLost } from '../../ui/strayKeys';
import { useLiveList, useLiveSelect } from '../inspector/live';
import { useCanEdit } from '../timeline/access';
import { carried, readField, type TextState } from '../viewer/typingHistory';
import { useRows } from './rows';
import { beginsStep, type LastTyped } from './typingSteps';
import './captionList.css';

/** Where the cursor goes in a line that is come to. */
type Cursor = number | 'end';

/** Whether a caption stands in one row, with none in it to go up or down to. */
function isOneRow(el: HTMLTextAreaElement): boolean {
  const { lineHeight, paddingTop, paddingBottom } = getComputedStyle(el);
  const height = el.scrollHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
  return height < 1.5 * parseFloat(lineHeight);
}

/** How high a line of the list is likely to be, by about how many letters stand in one row of it. */
const guessedHeight = (text: string): number =>
  text.split('\n').reduce((sum, part) => sum + 17 * Math.max(1, Math.ceil(part.length / 34)), 17);

/** What a line calls. It stays the same object, so that a line is drawn again only for what it shows. */
interface Lines {
  menu: (id: ID) => MenuEntry[];
  /** The text of the line that has the keyboard was changed by something else than typing. */
  changed: () => void;
  composing: () => boolean;
}

/** `onBack`: in a small window the list lies over the inspector, and this leads back to it. */
export function CaptionList({ onBack }: { onBack?: () => void }) {
  const session = useSession();
  const canEdit = useCanEdit();
  const player = usePlayer();
  const rate = useProject((p) => fpsOf(p.settings));
  const seq = useProject((p) => p.seq);
  const tracks = useLiveList(captionTracks);
  // Two files brought in one after the other are both called "Captions": the tag they have in the timeline
  // tells them apart.
  const tags = useLiveSelect((p) => tracks.map((t) => trackLabel(p, t)).join(' ')).split(' ');
  const chosen = useCaptionList((s) => s.track);
  const track = tracks.find((t) => t.id === chosen) ?? tracks[0];
  const clips = useLiveList((p) => (track ? captionsOf(p, track.id) : []));
  const selected = useUI((s) => (s.selection.length === 1 ? s.selection[0] : null));
  const [at, setAt] = useState<ID | null>(selected);
  const [now, setNow] = useState<ID | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const hint = useId();
  /** The line that is being typed into, with what has been typed into it. */
  const open = useRef<{ id: ID; last: LastTyped | null; before: TextState | null; composing: boolean }>(null);

  const has = (id: ID | null): id is ID => !!id && clips.some((c) => c.id === id);
  // The one line that Tab comes to.
  const stop = has(at) ? at : has(now) ? now : (clips[0]?.id ?? null);
  const ids = useMemo(() => clips.map((c) => c.id), [clips]);
  const rows = useRows(list, ids, (i) => guessedHeight(clips[i].text?.content ?? ''), stop);

  // The caption the playhead is on.
  useLayoutEffect(() => {
    if (!player || !track) return;
    const look = (frame: number): void => {
      const clip = clipAt(session.store.get(), track.id, Math.floor(frame));
      setNow(clip?.text ? clip.id : null);
    };
    look(player.getFrame());
    return player.onFrame(look);
  }, [player, session, track, clips]);

  const line = (id: ID): HTMLElement | null =>
    list.current?.querySelector<HTMLElement>(`[data-line="${CSS.escape(id)}"]`) ?? null;
  const show = (id: ID, where?: 'middle'): void => {
    // Not under the hands of somebody who writes in another line.
    if (!list.current?.contains(document.activeElement)) rows.reveal(id, where);
  };
  // A caption that is selected elsewhere is the one the list goes on from.
  const followed = useRef(selected);
  useEffect(() => {
    if (followed.current === selected) return;
    followed.current = selected;
    const clip = selected ? session.store.get().clips[selected] : undefined;
    if (!clip || open.current?.id === selected) return;
    if (tracks.some((t) => t.id === clip.trackId)) useCaptionList.setState({ track: clip.trackId });
    setAt(clip.id);
    show(clip.id);
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (now) show(now);
  }, [now]); // eslint-disable-line react-hooks/exhaustive-deps
  // The list opens at the caption somebody was at, and so does the one of another track.
  const shownTrack = track?.id;
  useLayoutEffect(() => {
    if (stop) show(stop, 'middle');
  }, [shownTrack]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Put the keyboard into a line. */
  const go = (id: ID | undefined, cursor: Cursor): void => {
    if (!id) return;
    // It may be out of sight, and is drawn as the one that Tab comes to.
    if (!line(id)) flushSync(() => setAt(id));
    const el = line(id)?.querySelector('textarea');
    if (!el) return;
    el.focus({ preventScroll: true });
    const to = cursor === 'end' ? el.value.length : cursor;
    el.setSelectionRange(to, to);
    rows.reveal(id);
  };

  const enter = (el: HTMLTextAreaElement, id: ID): void => {
    if (open.current?.id === id) return;
    open.current = { id, last: null, before: null, composing: false };
    beginGesture();
    whenLost(el, () => whyTitleWent(id, seq));
    setAt(id);
    const p = session.store.get();
    const clip = p.clips[id] as Clip | undefined;
    if (!clip) return;
    if (!p.tracks[clip.trackId]?.locked) useUI.getState().set({ selection: [id] });
    const frame = player?.getFrame() ?? 0;
    if (frame < clip.start || frame >= clipEnd(clip)) cmd.seek(clip.start);
  };

  /** A line is left. A caption without a word would stay on the timeline and show nothing. */
  const leave = (): void => {
    const id = open.current?.id;
    open.current = null;
    beginGesture();
    const p = session.store.get();
    const clip = id ? (p.clips[id] as Clip | undefined) : undefined;
    if (!clip?.text || clip.text.content.trim() || !session.canEdit) return;
    if (p.tracks[clip.trackId]?.locked) return;
    commit([{ op: 'removeClip', id: clip.id }]);
    cmd.sayWithUndo('The empty caption was removed.');
  };
  const leaveNow = useRef(leave);
  leaveNow.current = leave;
  useEffect(() => () => leaveNow.current(), []);

  const write = (id: ID, text: string): void => {
    const shape = frameOf(session.store.root());
    patchClips([id], (c) => (c.text ? { text: { ...c.text, ...typed(c, text, shape) } } : {}), true);
  };

  /** Make two lines of one, or one of two, and go on typing where the words are now. */
  const cut = (run: () => CaptionTyped): void => {
    let done: CaptionTyped | null = null;
    flushSync(() => void (done = run()));
    const { said, id, at: cursor } = done as unknown as CaptionTyped;
    if (said) toast(said, 'info');
    go(id, cursor);
  };
  const split = (id: ID): void => {
    const el = line(id)?.querySelector('textarea');
    if (el) cut(() => splitCaptionIn(session, id, el.selectionStart));
  };
  const join = (id: ID): void => cut(() => joinCaptionsIn(session, id));

  /** Take a caption out of the film, and go on in the one before it. */
  const remove = (id: ID): void => {
    const i = clips.findIndex((c) => c.id === id);
    const next = clips[i - 1] ?? clips[i + 1];
    flushSync(() => commit([{ op: 'removeClip', id }]));
    if (!session.store.get().clips[id]) go(next?.id, 'end');
  };

  /** Undo or redo, and stay in the words it is about. */
  const step = (id: ID, run: () => void): void => {
    const before = clips[clips.findIndex((c) => c.id === id) - 1];
    beginGesture();
    flushSync(run);
    if (session.store.get().clips[id] || !before) return;
    // This line was the second half of the one before it.
    const joined = session.store.get().clips[before.id] as Clip | undefined;
    const [was, is] = [before.text?.content ?? '', joined?.text?.content ?? ''];
    go(before.id, carried(was, is, was.length));
  };

  const onKeyDown = (e: React.KeyboardEvent): void => {
    const el = e.target;
    const id = open.current?.id;
    if (!(el instanceof HTMLTextAreaElement) || !id || e.nativeEvent.isComposing) return;
    const i = clips.findIndex((c) => c.id === id);
    const caret = el.selectionStart === el.selectionEnd ? el.selectionStart : null;
    const [first, last] = [caret === 0, caret === el.value.length];
    const before = (): void => go(clips[i - 1]?.id, 'end');
    const after = (): void => go(clips[i + 1]?.id, 0);
    const forward = getComputedStyle(el).direction === 'rtl' ? 'arrowleft' : 'arrowright';
    const keys = eventKeys(e.nativeEvent);
    const act = ((): (() => void) | null => {
      switch (keys) {
        case 'escape':
          return () => {
            spendKeys();
            el.blur();
          };
        case 'enter':
          return () => go(clips[i + 1]?.id, 'end');
        case 'mod+enter':
          return () => split(id);
        case 'backspace':
          // Held down it takes the letters away, and stops where the line begins.
          if (!first) return null;
          return () => void (e.repeat || (el.value.trim() ? join(id) : remove(id)));
        case 'delete':
          if (!last || !clips[i + 1]) return null;
          return () => void (e.repeat || join(clips[i + 1].id));
        case 'arrowup':
          return isOneRow(el) ? before : null;
        case 'arrowdown':
          return isOneRow(el) ? after : null;
        case 'arrowleft':
        case 'arrowright':
          if (keys === forward) return last ? after : null;
          return first ? before : null;
        case 'mod+z':
          return () => step(id, () => cmd.undoStep());
        case 'mod+y':
        case 'mod+shift+z':
          return () => step(id, () => cmd.redo());
        default:
          return null;
      }
    })();
    if (act) {
      e.preventDefault();
      e.stopPropagation();
      act();
    } else if (keys === 'arrowup' || keys === 'arrowdown') {
      e.stopPropagation();
      // In a caption of several rows the key goes through those first, and to its beginning or its end.
      const [start, end] = [el.selectionStart, el.selectionEnd];
      setTimeout(() => {
        if (document.activeElement !== el || el.selectionStart !== start || el.selectionEnd !== end) return;
        if (keys === 'arrowup') before();
        else after();
      }, 0);
    }
  };

  const onInput = (e: React.FormEvent): void => {
    const el = e.target;
    const line = open.current;
    if (!(el instanceof HTMLTextAreaElement) || !line) return;
    const after = readField(el);
    const kind = (e.nativeEvent as InputEvent).inputType ?? '';
    // What an input method composes is one step, begun as it began.
    if (!line.composing && beginsStep(line.last, line.before ?? after, after, kind)) beginGesture();
    line.last = { after, kind };
    line.before = null;
    write(line.id, after.text);
  };

  useEffect(() => {
    const el = list.current;
    if (!el) return;
    // React's event of this name is another one, which says nothing of what is erased.
    const note = (e: Event): void => {
      if (open.current && e.target instanceof HTMLTextAreaElement) open.current.before = readField(e.target);
    };
    el.addEventListener('beforeinput', note);
    return () => el.removeEventListener('beforeinput', note);
  }, []);

  const menu = (id: ID): MenuEntry[] => [
    { label: 'Split at the cursor', keys: 'mod+enter', onSelect: () => split(id) },
    {
      label: 'Join to the one before',
      off: clips[0]?.id === id && FIRST_ALREADY,
      onSelect: () => join(id),
    },
    'separator',
    { label: 'Delete', danger: true, onSelect: () => remove(id) },
  ];
  const calls = useRef({ menu });
  calls.current = { menu };
  const lines = useMemo<Lines>(
    () => ({
      menu: (id) => calls.current.menu(id),
      changed: () => void (open.current && (open.current.last = null)),
      composing: () => !!open.current?.composing,
    }),
    [],
  );

  if (!track) return null;
  const locked = track.locked;
  return (
    <div className="capt">
      {(onBack || tracks.length > 1) && (
        <div className="capt__head">
          {onBack && (
            <Button size="sm" variant="ghost" onClick={onBack}>
              <ArrowLeft /> Inspector
            </Button>
          )}
          {tracks.length > 1 && (
            <Select
              ariaLabel="Track"
              value={track.id}
              options={tracks.map((t, i) => ({ value: t.id, label: `${tags[i]} ${closedOff(t.name)}` }))}
              onChange={(id) => useCaptionList.setState({ track: id })}
            />
          )}
        </div>
      )}
      {locked && (
        <p className="capt__locked">
          <Lock /> {LOCKED_TRACK}
        </p>
      )}
      <div
        className="capt__list"
        ref={list}
        onScroll={rows.onScroll}
        onFocus={(e) => {
          const id = e.target.closest<HTMLElement>('[data-line]')?.dataset.line;
          if (id && e.target instanceof HTMLTextAreaElement) enter(e.target, id);
        }}
        onBlur={(e) => {
          // The window going to the back takes the keyboard without the line being left.
          if (e.target === document.activeElement || !(e.target instanceof HTMLTextAreaElement)) return;
          leave();
        }}
        onClick={(e) => {
          const row = (e.target as Element).closest<HTMLElement>('[data-line]');
          const id = row?.dataset.line;
          if (!id || (e.target as Element).closest('button')) return;
          // On the time: hear it from its beginning.
          if (!(e.target instanceof HTMLTextAreaElement)) {
            go(id, 'end');
            cmd.seek(session.store.get().clips[id].start);
          }
        }}
        onKeyDown={onKeyDown}
        onInput={onInput}
        onCompositionStart={() => {
          if (!open.current) return;
          open.current.composing = true;
          beginGesture();
        }}
        onCompositionEnd={() => {
          if (!open.current) return;
          open.current.composing = false;
          open.current.last = null;
        }}
      >
        <ol
          style={{ height: rows.height }}
          aria-label="Captions"
          aria-describedby={canEdit && !locked ? hint : undefined}
        >
          {rows.shown.map((i) => (
            <Line
              key={clips[i].id}
              id={clips[i].id}
              index={i}
              of={clips.length}
              top={rows.tops[i]}
              time={formatClock(clips[i].start / rate, true)}
              text={clips[i].text?.content ?? ''}
              now={clips[i].id === now}
              stop={clips[i].id === stop}
              fixed={!canEdit || locked}
              lines={lines}
              observer={rows.observer}
            />
          ))}
        </ol>
      </div>
      {canEdit && !locked && (
        <p className="capt__keys" id={hint}>
          <span>
            <Kbd keys="enter" /> next
          </span>
          <span>
            <Kbd keys="mod+enter" /> split
          </span>
          <span>
            <Kbd keys="backspace" /> at the start: join
          </span>
        </p>
      )}
    </div>
  );
}

const Line = memo(function Line({
  id,
  index,
  of,
  top,
  time,
  text,
  now,
  stop,
  fixed,
  lines,
  observer,
}: {
  id: ID;
  index: number;
  /** How many there are: most of them are not in the page. */
  of: number;
  top: number;
  time: string;
  text: string;
  /** The playhead is on it. */
  now: boolean;
  /** Tab comes to this one. */
  stop: boolean;
  fixed: boolean;
  lines: Lines;
  observer: ResizeObserver;
}) {
  const row = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    observer.observe(el);
    return () => observer.unobserve(el);
  }, [observer]);
  const box = useRef<HTMLTextAreaElement>(null);
  // Changed by an undo, or by somebody else: the cursor stays in the words it was in. Not under an input
  // method at work, which writes the line again with its next step.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || el.value === text) return;
    const mine = document.activeElement === el;
    if (mine && lines.composing()) return;
    const was = readField(el);
    el.value = text;
    if (!mine) return;
    el.setSelectionRange(carried(was.text, text, was.start), carried(was.text, text, was.end));
    lines.changed();
  }, [text, lines]);
  return (
    <li
      ref={row}
      className={cx('capt__line', stop && 'capt__line--at')}
      style={{ top }}
      data-line={id}
      aria-current={now || undefined}
      aria-posinset={index + 1}
      aria-setsize={of}
    >
      <span className="capt__time mono">{time}</span>
      <textarea
        ref={box}
        className="capt__text"
        aria-label={`Caption at ${time}`}
        dir="auto"
        rows={1}
        defaultValue={text}
        readOnly={fixed}
        tabIndex={stop ? 0 : -1}
        autoComplete="off"
      />
      {stop && !fixed && (
        <MenuButton
          label="More for this caption"
          className="icon-btn capt__more"
          align="end"
          items={() => lines.menu(id)}
        >
          <MoreHorizontal />
        </MenuButton>
      )}
    </li>
  );
});
