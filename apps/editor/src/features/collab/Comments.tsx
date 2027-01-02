import {
  Check,
  CircleCheck,
  CornerDownRight,
  CornerLeftUp,
  MessageSquarePlus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import {
  closedOff,
  formatTimecode,
  initials,
  MAIN,
  type Comment,
  type ID,
  type ProjectSettings,
} from '@tandem/core';
import {
  useAuthorColor,
  useComments,
  useDeparted,
  useFrame,
  usePeers,
  usePlayer,
  useProject,
  useSession,
  useSessionMeta,
} from '../../session/hooks';
import { cmd, MAIN_ONLY } from '../../state/commands';
import { commentDeleted } from '../../state/deletedComment';
import { useUI } from '../../state/ui';
import { confirm } from '../../ui/confirm';
import { Button, cx, tip, toast } from '../../ui/core';
import { handFocus, usingKeyboard } from '../../ui/layers';
import { usePlace } from '../editor/places';
import { isPhone } from '../share/device';
import { TO_MAIN } from '../timeline/crumbTrail';
import { draftComment, draftReply, draftsOf, useDrafts, type ReplyDraft } from './drafts';
import { namesIn } from './people';
import { keepSeen, seenAll, useNewComments } from './unread';
import './collab.css';

function ago(t: number): string {
  const s = Math.max(1, Math.round((Date.now() - t) / 1000));
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/**
 * The playhead's frame while a comment is pinned to it, and `null` everywhere else: all the list
 * has to know of the playhead. It changes when the playhead comes to a comment or leaves one, not
 * with every frame played, so the list is not rendered again for each of them.
 */
function usePinnedFrame(comments: Comment[]): number | null {
  const player = usePlayer();
  // Comments are pinned to frames of the main timeline: the playhead inside a compound clip counts
  // frames of its own, and stands on none of theirs.
  const onMain = useProject((p) => p.seq === MAIN);
  const [pinned, setPinned] = useState<number | null>(null);
  useEffect(() => {
    if (!player) return;
    if (!onMain) {
      setPinned(null);
      return;
    }
    const look = (at: number) => {
      const frame = Math.floor(at);
      setPinned(comments.some((c) => Math.abs(c.frame - frame) < 1) ? frame : null);
    };
    look(player.getFrame());
    return player.onFrame(look);
  }, [player, comments, onMain]);
  return pinned;
}

/** Where a new comment would be pinned: the playhead, as it moves. */
function PlayheadTimecode({ settings }: { settings: ProjectSettings }) {
  return <span className="mono composer__tc">{formatTimecode(useFrame(), settings)}</span>;
}

/**
 * Where the keyboard goes on from an action that takes its own comment out of the list: to the
 * comment that moves up into its place, else to the one before it, else to the box for writing a
 * new one. With `stays`, to the comment itself if it is still there.
 */
function handOn(action: HTMLElement, stays = false): void {
  const panel = action.closest('.panel');
  const cards = () => Array.from(panel?.querySelectorAll<HTMLElement>('.comment') ?? []);
  const index = cards().findIndex((card) => card.contains(action));
  const own = cards()[index];
  handFocus(action, () => {
    const left = cards();
    const card = stays && own?.isConnected ? own : (left[index] ?? left[index - 1]);
    return (
      card?.querySelector<HTMLElement>('.comment__actions button') ??
      panel?.querySelector<HTMLElement>('.composer textarea')
    );
  });
}

/** How long comments have to be on the screen to count as seen. */
const SEEN_AFTER_MS = 2000;

/**
 * The comments that were new when the panel was opened, or have come since. They are marked for as
 * long as it is open, so that one still sees which they were. To the tab and to the next visit they
 * count as seen after a moment in front of somebody.
 */
function useFresh(comments: Comment[]): ReadonlySet<ID> {
  const session = useSession();
  const { user } = useSessionMeta();
  const news = useNewComments();
  const [fresh, setFresh] = useState(news);
  if ([...news].some((id) => !fresh.has(id))) setFresh(new Set([...fresh, ...news]));
  const [front, setFront] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const look = () => setFront(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, []);
  useEffect(() => {
    if (!news.size || !front) return;
    const timer = setTimeout(() => keepSeen(session.id, seenAll(comments, user.id)), SEEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [session.id, comments, user.id, news, front]);
  return fresh;
}

/** On a screen that is touched, Enter is the only way to begin a line, and a button sends. */
const touched = (): boolean => matchMedia('(pointer: coarse)').matches;

/** The box grows with what is written in it, where the style sheet cannot do that by itself. */
function useGrow(box: RefObject<HTMLTextAreaElement | null>, text: string): void {
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || CSS.supports('field-sizing', 'content')) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [box, text]);
}

export function CommentsPanel() {
  const session = useSession();
  const meta = useSessionMeta();
  const settings = useProject((p) => p.settings);
  const comments = useComments();
  const drafts = useDrafts(session.id);
  const text = drafts.comment;
  const setText = (comment: string) => draftComment(session.id, comment);
  const [showResolved, setShowResolved] = useState(false);
  const canComment = session.canComment;
  const open = useMemo(() => comments.filter((c) => !c.resolved), [comments]);
  // A comment somebody is answering stays where it is, whoever resolves it meanwhile: the words
  // belong to it, and they are not taken from under the hands that write them.
  const list = useMemo(
    () => (showResolved ? comments : comments.filter((c) => !c.resolved || c.id in drafts.replies)),
    [showResolved, comments, drafts.replies],
  );
  const lost = useLostReplies(comments, drafts.replies);
  const pinned = usePinnedFrame(list);
  const box = useRef<HTMLTextAreaElement>(null);
  const inside = useProject((p) => p.seq !== MAIN);
  const depth = useUI((s) => s.seqPath.length);
  const note = useId();
  const hint = useId();
  const [writing, setWriting] = useState(false);
  useGrow(box, text);

  const fresh = useFresh(comments);
  const place = usePlace<HTMLDivElement>('comments', session.id);
  const asked = useUI((s) => s.revealComment);
  // Opened with something new, the panel begins there. Otherwise it is where it was left.
  useLayoutEffect(() => {
    if (!asked) place.ref.current?.querySelector('[data-new]')?.scrollIntoView({ block: 'nearest' });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (!asked) return;
    place.ref.current?.querySelector(`[data-comment="${asked}"]`)?.scrollIntoView({ block: 'nearest' });
    useUI.getState().set({ revealComment: null });
  }, [asked]); // eslint-disable-line react-hooks/exhaustive-deps

  const post = () => {
    const body = text.trim();
    if (!body) return;
    // A comment is pinned to a frame of the main timeline, and the playhead inside a compound
    // clip is on none. What was written stays in the box.
    if (session.store.looking() !== MAIN) {
      toast(MAIN_ONLY, 'info');
      return;
    }
    const id = session.review.add({
      frame: Math.floor(meta.player?.getFrame() ?? 0),
      text: body,
      authorId: meta.user.id,
      authorName: meta.user.name,
      authorColor: meta.user.color,
      x: null,
      y: null,
    });
    setText('');
    useUI.getState().set({ revealComment: id });
  };

  return (
    <>
      <div className="panel__head">
        <span className="panel__title comments__count" data-none={!open.length || undefined}>
          {open.length ? `${open.length} open` : 'None open'}
        </span>
        <span className="panel__spacer" />
        <button className="chip" aria-pressed={showResolved} onClick={() => setShowResolved(!showResolved)}>
          Show resolved
        </button>
      </div>
      <div className="panel__body comments" {...place}>
        {canComment &&
          lost.map(([id, reply]) => (
            <LostReply
              key={id}
              text={reply}
              onUse={() => {
                setText(text.trim() ? `${text.trimEnd()}\n${reply}` : reply);
                draftReply(session.id, id, { text: '', open: false });
                box.current?.focus();
              }}
              onDiscard={(button) => {
                handOn(button);
                draftReply(session.id, id, { text: '', open: false });
              }}
            />
          ))}
        {list.length === 0 && lost.length === 0 ? (
          <div className="empty">
            <MessageSquarePlus />
            <b>{comments.length ? 'All caught up' : 'No comments yet'}</b>
            {!canComment
              ? 'What the others say about a moment stands here as soon as they have written it.'
              : inside
                ? 'Comments live on the main timeline. Go back to leave one at the playhead there.'
                : 'Write something about this moment. The comment stays at the playhead’s place, and everyone sees it at once.'}
          </div>
        ) : (
          list.map((c) => (
            <CommentCard
              key={c.id}
              comment={c}
              current={pinned !== null && Math.abs(c.frame - pinned) < 1}
              tc={formatTimecode(c.frame, settings)}
              draft={drafts.replies[c.id]}
              fresh={fresh.has(c.id)}
            />
          ))
        )}
      </div>
      <div className="composer">
        <textarea
          ref={box}
          dir="auto"
          value={text}
          aria-label="Comment at the playhead"
          aria-describedby={!canComment ? undefined : inside ? note : touched() ? undefined : hint}
          onFocus={() => setWriting(true)}
          onBlur={() => setWriting(false)}
          placeholder={
            !canComment ? 'You have view-only access' : inside ? MAIN_ONLY : 'Add a comment at the playhead…'
          }
          disabled={!canComment}
          rows={2}
          onChange={(e) => {
            // A note is about the moment that prompted it. Playback stops with its first
            // character, so the playhead is still on that moment when the note is posted, however
            // long the writing takes.
            if (!text && e.target.value) session.hush();
            setText(e.target.value);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            // Enter that chooses a word somebody is composing is not one that sends.
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') {
              // The words stay, and the keys are the film's again.
              e.currentTarget.blur();
            } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !(e.shiftKey || touched()))) {
              e.preventDefault();
              post();
            }
          }}
        />
        <div className="composer__foot">
          {/* The playhead inside a compound clip is no place to pin a comment to. What stands in
              the place of its timecode leads to where there is one, with what was written so far. */}
          {canComment && inside ? (
            <>
              <span id={note} hidden>
                {MAIN_ONLY}
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="composer__back"
                icon={<CornerLeftUp />}
                onClick={() => {
                  box.current?.focus();
                  cmd.backToParent(depth);
                }}
              >
                {TO_MAIN}
              </Button>
            </>
          ) : (
            <span className="composer__at">
              <PlayheadTimecode settings={settings} />
              {canComment && !touched() && (
                <span id={hint} className="composer__hint" hidden={!writing}>
                  Enter sends, Shift+Enter begins a new line
                </span>
              )}
            </span>
          )}
          <Button
            size="sm"
            variant="primary"
            disabled={!canComment || inside || !text.trim()}
            onClick={() => {
              // With nothing left to post the button is switched off, under the keyboard that
              // pressed it: that goes back to the box, where the next note is written.
              if (usingKeyboard()) box.current?.focus();
              post();
            }}
          >
            Comment
          </Button>
        </div>
      </div>
    </>
  );
}

const noSeen: ReadonlySet<ID> = new Set();

/**
 * Replies in the writing whose comment has gone, with what they say. Only once it is certain that
 * it has: a project that is being loaded has none of its comments for a moment.
 */
function useLostReplies(comments: Comment[], replies: Readonly<Record<ID, ReplyDraft>>): [ID, string][] {
  const session = useSession();
  const { shared } = useSessionMeta();
  const settled = useSyncExternalStore(session.settled.subscribe, session.settled.get);
  const [whole, setWhole] = useState(false);
  if (settled && !whole) setWhole(true);
  const seen = useRef(noSeen);
  return useMemo(() => {
    const here = new Set(comments.map((c) => c.id));
    const were = seen.current;
    seen.current = new Set([...were, ...here]);
    return Object.entries(replies)
      .filter(([id, r]) => r.text.trim() && !here.has(id) && (!shared || whole || were.has(id)))
      .map(([id, r]) => [id, r.text]);
  }, [comments, replies, shared, whole]);
}

/** What was being written in reply to a comment that somebody has deleted: not lost with it. */
function LostReply({
  text,
  onUse,
  onDiscard,
}: {
  text: string;
  onUse: () => void;
  onDiscard: (button: HTMLElement) => void;
}) {
  return (
    <div className="comment comment--resolved">
      <div className="comment__note">The comment you were replying to was deleted. Your reply:</div>
      <div className="comment__text">{text}</div>
      <div className="comment__actions">
        <button onClick={onUse}>Use as a new comment</button>
        <button className="comment__del" onClick={(e) => onDiscard(e.currentTarget)}>
          <Trash2 /> Discard
        </button>
      </div>
    </div>
  );
}

function ReplyAuthor({ reply: r }: { reply: Comment['replies'][number] }) {
  return <b style={{ color: useAuthorColor(r.authorId, r.authorColor) }}>{r.authorName}</b>;
}

/** Who resolved the comment that is being answered here, while it was: "Ada resolved this." */
function ResolvedMeanwhile({ id }: { id: ID }) {
  const session = useSession();
  const peers = usePeers();
  const departed = useDeparted();
  const by = session.review.settledBy(id);
  // Whoever is to be told of it did not do it themselves.
  if (by === session.awareness.clientID) return null;
  const who = [...peers, ...departed].find((p) => p.clientId === by);
  return (
    <>{who ? `${closedOff(who.user.name)} resolved this.` : 'This was resolved.'} You can still reply.</>
  );
}

/** Rendered again only when its comment, its timecode, its reply or its place under the playhead changes. */
const CommentCard = memo(function CommentCard({
  comment: c,
  current,
  tc,
  draft,
  fresh,
}: {
  comment: Comment;
  current: boolean;
  tc: string;
  /** What is being written in reply, from `drafts.ts`. */
  draft: ReplyDraft | undefined;
  /** There is something in it that was not seen before the panel was opened. */
  fresh: boolean;
}) {
  const session = useSession();
  const meta = useSessionMeta();
  const reply = draft?.text ?? '';
  const mine = c.authorId === meta.user.id;
  const canComment = session.canComment;
  const replying = canComment && !!draft?.open;
  // The box takes the keyboard when it was asked for, and not when the panel comes back with it.
  const asked = useRef(false);
  const write = (patch: Partial<ReplyDraft>) => draftReply(session.id, c.id, patch);
  useEffect(
    () => () => {
      // A box with nothing in it is not kept once its card has gone.
      if (!draftsOf(session.id).replies[c.id]?.text.trim())
        draftReply(session.id, c.id, { text: '', open: false });
    },
    [session.id, c.id],
  );
  const send = () => {
    const body = reply.trim();
    // With nothing written, Enter gives the reply up as Escape does.
    if (!body) return write({ text: '', open: false });
    session.review.reply(c.id, {
      text: body,
      authorId: meta.user.id,
      authorName: meta.user.name,
      authorColor: meta.user.color,
    });
    write({ text: '', open: false });
  };
  const remove = async (button: HTMLElement) => {
    const answered = new Map(
      c.replies
        .filter((r) => r.authorId !== meta.user.id)
        .map((r) => [r.authorId || r.authorName, r.authorName]),
    );
    if (answered.size) {
      const sure = await confirm({
        title: 'Delete this comment and its replies?',
        message: `${namesIn([...answered.values()])} replied to it. The replies are deleted as well, for everyone.`,
        confirmLabel: 'Delete comment',
        danger: true,
      });
      if (!sure) return;
    }
    handOn(button);
    const taken = session.review.remove(c.id);
    if (!taken) return;
    const putBack = () => session.canComment && session.review.putBack(taken);
    commentDeleted(session.doc, putBack);
    toast(
      taken.replies.length ? 'Comment and replies deleted.' : 'Comment deleted.',
      'info',
      { label: 'Undo', run: putBack },
      undefined,
      undefined,
      // The keys bring it back as well.
      (end) =>
        session.review.subscribe(() => {
          if (session.review.get().some(({ id }) => id === c.id)) end();
        }),
    );
  };
  const color = useAuthorColor(c.authorId, c.authorColor);
  const goThere = () => {
    // Whoever watches on a phone wants to look at what is meant, which would play on.
    if (isPhone()) session.player?.pause();
    cmd.seekMain(c.frame);
  };
  return (
    <div
      className={cx('comment', c.resolved && 'comment--resolved')}
      // The buttons of all comments have the same words: whoever comes to them with Tab hears whose they are.
      role="group"
      aria-label={`Comment by ${c.authorName} at ${tc}`}
      data-current={current}
      data-comment={c.id}
      data-new={fresh || undefined}
    >
      <div className="comment__head">
        <span className="avatar avatar--sm" style={{ background: color }}>
          {initials(c.authorName)}
        </span>
        <b dir="auto">{c.authorName}</b>
        <span className="comment__ago">{ago(c.createdAt)}</span>
        {fresh && <span className="badge badge--accent">New</span>}
        <span style={{ flex: 1 }} />
        {c.resolved && (
          <span className="comment__done" role="img" aria-label="Resolved" {...tip('Resolved')}>
            <CircleCheck />
          </span>
        )}
        <button
          className="comment__tc mono"
          aria-label={`Jump to ${tc}`}
          onClick={goThere}
          {...tip('Jump to this moment')}
        >
          {tc}
        </button>
      </div>
      {/* On a phone the time is small, and the text goes there as well. The time is what is read out. */}
      <div className="comment__text" dir="auto" onClick={isPhone() ? goThere : undefined}>
        {c.text}
      </div>
      {c.replies.map((r) => (
        <div key={r.id} className="comment__reply">
          <CornerDownRight />
          <div>
            <ReplyAuthor reply={r} /> <span className="comment__ago">{ago(r.createdAt)}</span>
            <div dir="auto">{r.text}</div>
          </div>
        </div>
      ))}
      {replying ? (
        <div className="comment__replybox">
          {/* Always there while a reply is written, so that a screen reader says what appears in it. */}
          <div className="comment__note" role="status">
            {c.resolved && <ResolvedMeanwhile id={c.id} />}
          </div>
          <input
            autoFocus={asked.current}
            dir="auto"
            value={reply}
            aria-label="Reply"
            placeholder="Reply…"
            onChange={(e) => write({ text: e.target.value })}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key !== 'Enter' && e.key !== 'Escape') return;
              e.preventDefault();
              // Sent or given up, the field goes: the keyboard returns to the comment's actions.
              // One that was resolved meanwhile leaves the list with that, and hands it on.
              handOn(e.currentTarget, true);
              if (e.key === 'Enter') send();
              else write({ open: false });
            }}
            onBlur={() => !reply.trim() && write({ text: '', open: false })}
          />
        </div>
      ) : (
        canComment && (
          <div className="comment__actions">
            <button
              onClick={() => {
                asked.current = true;
                write({ open: true });
              }}
            >
              {reply.trim() ? 'Go on with your reply' : 'Reply'}
            </button>
            <button
              onClick={(e) => {
                // Resolved comments leave the list unless they are being shown.
                handOn(e.currentTarget);
                session.review.update(c.id, { resolved: !c.resolved });
              }}
            >
              {c.resolved ? (
                <>
                  <RotateCcw /> Reopen
                </>
              ) : (
                <>
                  <Check /> Resolve
                </>
              )}
            </button>
            {(mine || meta.role === 'owner') && (
              <button className="comment__del" onClick={(e) => void remove(e.currentTarget)}>
                <Trash2 /> Delete
              </button>
            )}
          </div>
        )
      )}
    </div>
  );
});
