/**
 * What of the selection is there. A step that is taken back takes the clip or the transition away that it had
 * made, and Redo brings it back. It stays selected for that. Until then it is as if nothing were selected:
 * nobody is offered to delete it, and no panel is about it.
 */
import type { ID, Project, Transition } from '@tandem/core';
import type { UIState } from './ui';

type HeldTransition = UIState['selectedTransition'];

export const selectedThere = (p: Project, selection: readonly ID[]): ID[] =>
  selection.filter((id) => Object.hasOwn(p.clips, id));

export function transitionThere(p: Project, held: HeldTransition): Transition | null {
  const clip = held && Object.hasOwn(p.clips, held.clipId) ? p.clips[held.clipId] : null;
  return (clip && (held!.side === 'in' ? clip.transIn : clip.transOut)) ?? null;
}

/** Whether a clip or a transition is selected. */
export const anySelected = (
  p: Project,
  { selection, selectedTransition }: Pick<UIState, 'selection' | 'selectedTransition'>,
): boolean => selectedThere(p, selection).length > 0 || transitionThere(p, selectedTransition) !== null;
