/**
 * What somebody has begun to write in the comments of a project and has not sent: a new comment,
 * and replies by the comment they are to. It is not part of any panel, so it is still there when the
 * panel is closed, the comment is resolved or deleted by somebody else, the project is left and
 * opened again, or the page is loaded again. It goes with the tab.
 */
import { useSyncExternalStore } from 'react';
import type { ID } from '@tandem/core';

export interface ReplyDraft {
  text: string;
  /** The box for it is on screen. Given up with Escape, the words are kept for the next time. */
  open: boolean;
}

export interface Drafts {
  /** The comment at the playhead that is being written. */
  comment: string;
  replies: Readonly<Record<ID, ReplyDraft>>;
}

const NONE: Drafts = { comment: '', replies: {} };
const KEY = 'tandem.drafts.';

const kept = new Map<ID, Drafts>();
const listeners = new Set<() => void>();

function read(project: ID): Drafts {
  try {
    const { comment, replies } = JSON.parse(sessionStorage.getItem(KEY + project) ?? '') as Drafts;
    if (typeof comment !== 'string' || typeof replies !== 'object' || replies === null) return NONE;
    const list = Object.entries(replies).filter(([, r]) => typeof r?.text === 'string');
    return {
      comment,
      replies: Object.fromEntries(list.map(([id, r]) => [id, { text: r.text, open: r.open === true }])),
    };
  } catch {
    // Nothing kept, or a browser that keeps nothing: then it is kept for as long as the page is.
    return NONE;
  }
}

export function draftsOf(project: ID): Drafts {
  let drafts = kept.get(project);
  if (!drafts) kept.set(project, (drafts = read(project)));
  return drafts;
}

function write(project: ID, drafts: Drafts): void {
  const empty = !drafts.comment && !Object.keys(drafts.replies).length;
  kept.set(project, empty ? NONE : drafts);
  try {
    if (empty) sessionStorage.removeItem(KEY + project);
    else sessionStorage.setItem(KEY + project, JSON.stringify(drafts));
  } catch {
    /* kept for as long as the page is */
  }
  for (const fn of Array.from(listeners)) fn();
}

export const draftComment = (project: ID, comment: string): void =>
  write(project, { ...draftsOf(project), comment });

/** Change what is written in reply to a comment. With nothing written and the box closed, it is gone. */
export function draftReply(project: ID, to: ID, patch: Partial<ReplyDraft>): void {
  const drafts = draftsOf(project);
  const { [to]: was = { text: '', open: false }, ...others } = drafts.replies;
  const now = { ...was, ...patch };
  write(project, { ...drafts, replies: now.open || now.text.trim() ? { ...others, [to]: now } : others });
}

/** The project goes on under another id: whatever was being written in it goes along. */
export function moveDrafts(from: ID, to: ID): void {
  const drafts = draftsOf(from);
  if (drafts === NONE) return;
  write(to, drafts);
  write(from, NONE);
}

const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export const useDrafts = (project: ID): Drafts => useSyncExternalStore(subscribe, () => draftsOf(project));
