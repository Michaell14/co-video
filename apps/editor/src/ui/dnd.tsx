/**
 * Pointer-driven drag and drop for things that live inside the app (assets, effects, transitions,
 * presets). Unlike HTML5 DnD this gives drop targets live pointer positions, which the timeline
 * needs to draw an exact, snapped preview of where a clip will land.
 */
import { Ban, GripVertical } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import type { Clip, ShapeProps, TextProps } from '@tandem/core';
import { isDoublePress, type Press } from './press';

export type DragPayload =
  /**
   * A file of the project. With `sourceIn` and `sourceOut`, in seconds, it is that stretch of the
   * file and not all of it: what is marked in the source monitor. `rest` are the other files that
   * are dragged with it, in the order they are to follow it.
   */
  | { kind: 'asset'; assetId: string; sourceIn?: number; sourceOut?: number; rest?: string[] }
  /**
   * Files from the computer. The browser hands them over once they are dropped. While they are only
   * held over the page there are none here, and it says no more of them than their types, which can
   * be empty as well.
   */
  | { kind: 'files'; files: File[]; types: string[] }
  | { kind: 'effect'; type: string }
  /** A look, or none in place of the one a clip has. */
  | { kind: 'look'; look: string | null }
  | { kind: 'transition'; type: string }
  /** A title, with where it stands and what else its clip begins with. */
  | { kind: 'text'; text: Partial<TextProps>; init: Partial<Clip> }
  | { kind: 'shape'; shape: Partial<ShapeProps> }
  | { kind: 'generator'; type: 'solid' | 'adjustment' }
  /** A compound clip of the library, by the sequence it shows. */
  | { kind: 'compound'; seq: string };

interface DragState {
  payload: DragPayload | null;
  label: string;
  x: number;
  y: number;
}

export const useDrag = create<DragState>(() => ({ payload: null, label: '', x: 0, y: 0 }));

/** Whether what is being dragged would be turned down where the pointer is. */
const useRefused = create<{ refused: boolean }>(() => ({ refused: false }));

/**
 * Say, while something is dragged, that it cannot be dropped where it is held right now, or that
 * it can again: the pointer and what is carried show it. Every drag begins as one that can.
 */
export function refuseDrop(refused: boolean): void {
  if (useRefused.getState().refused === refused) return;
  useRefused.setState({ refused });
  if (useDrag.getState().payload) document.body.style.cursor = refused ? 'no-drop' : 'grabbing';
}

type DropHandler = (payload: DragPayload, x: number, y: number) => boolean;
const handlers = new Set<DropHandler>();

/** Register a drop handler. Return true from the handler to accept the drop. */
export function onDrop(handler: DropHandler): () => void {
  handlers.add(handler);
  return () => handlers.delete(handler);
}

/** Offer what is let go of at a point to the handlers, and say whether one of them took it. */
export const dropAt = (payload: DragPayload, x: number, y: number): boolean =>
  Array.from(handlers).some((handler) => handler(payload, x, y));

/**
 * Files from the computer are held over a point where something can be dropped. The browser runs
 * such a drag and draws what is carried, so all there is to do here is to pass on where it is.
 */
export function holdFiles(types: string[], x: number, y: number): void {
  useDrag.setState({ payload: { kind: 'files', files: [], types }, label: '', x, y });
}

/** They have been dropped, or taken somewhere else. A drag of our own is left as it is. */
export function releaseFiles(): void {
  if (useDrag.getState().payload?.kind !== 'files') return;
  useDrag.setState({ payload: null });
  refuseDrop(false);
  document.body.style.cursor = '';
}

/** The last press that began on a drag source, to recognise the second press of a double-click. */
let lastPress: (Press & { source: EventTarget }) | null = null;

/** How far the pointer goes until it is dragging, in CSS pixels. */
const DRAG_FROM = 5;
/** The same for a finger. By then the browser has said whether it is scrolling the list (`pointercancel`). */
const DRAG_FROM_TOUCH = 18;

/**
 * Begin a drag from a pointerdown. A plain click (no movement) calls `onClick` instead, once per
 * double-click: people double-click a library tile to apply it and mean one, not two.
 */
export function beginDrag(
  e: React.PointerEvent,
  payload: DragPayload,
  label: string,
  onClick?: () => void,
): void {
  if (e.button !== 0) return;
  const startX = e.clientX;
  const startY = e.clientY;
  const press = { time: e.timeStamp, x: startX, y: startY, source: e.currentTarget };
  const repeated = lastPress?.source === press.source && isDoublePress(lastPress, press);
  lastPress = press;
  const from = e.pointerType === 'touch' ? DRAG_FROM_TOUCH : DRAG_FROM;
  let dragging = false;
  const move = (ev: PointerEvent) => {
    if (!dragging) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < from) return;
      dragging = true;
      document.body.style.cursor = 'grabbing';
    }
    useDrag.setState({ payload, label, x: ev.clientX, y: ev.clientY });
  };
  const finish = (ev: PointerEvent, cancelled: boolean) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', key, true);
    document.body.style.cursor = '';
    if (dragging) {
      if (!cancelled) dropAt(payload, ev.clientX, ev.clientY);
      useDrag.setState({ payload: null });
      refuseDrop(false);
      // A target that takes its refusal back as the drop is over has set the cursor again.
      document.body.style.cursor = '';
    } else if (!cancelled && !repeated) onClick?.();
  };
  const up = (ev: PointerEvent) => finish(ev, false);
  // The list is scrolled by the finger, or it has rested there and has a menu now.
  const cancel = (ev: PointerEvent) => finish(ev, true);
  const key = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      finish(new PointerEvent('pointerup'), true);
    }
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('keydown', key, true);
}

/** How far below the pointer the name of what is carried ends, with room to what is written under it. */
export const CARRIED_BELOW = 46;

export function DragLayer() {
  const ref = useRef<HTMLDivElement>(null);
  const active = useDrag((s) => !!s.payload && s.payload.kind !== 'files');
  const label = useDrag((s) => s.label);
  const refused = useRefused((s) => s.refused);
  useEffect(
    () =>
      useDrag.subscribe((s) => {
        if (ref.current) ref.current.style.transform = `translate(${s.x + 12}px, ${s.y + 14}px)`;
      }),
    [],
  );
  if (!active) return null;
  const { x, y } = useDrag.getState();
  return (
    <div
      ref={ref}
      className="drag-ghost"
      data-refused={refused || undefined}
      style={{ transform: `translate(${x + 12}px, ${y + 14}px)` }}
    >
      {refused ? <Ban /> : <GripVertical />}
      <bdi>{label}</bdi>
    </div>
  );
}

export const insideRect = (r: DOMRect, x: number, y: number): boolean =>
  x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
