/**
 * What has its handles in the picture: the mask of the clip that the open section "Mask" of the inspector
 * is about, or one of the areas that its open section "Hidden areas" is about. Both can be open at once.
 * Then the one that was opened or taken last has the handles: two boxes with handles on one picture, and
 * nobody knows which one a press is for. Nothing of it is in the project.
 */
import { create } from 'zustand';
import type { ID } from '@tandem/core';

export const useMaskInView = create<{ clip: ID | null }>(() => ({ clip: null }));

interface HiddenInView {
  /** The clip whose hidden areas are on show in the inspector, and the one of them that is open there. */
  clip: ID | null;
  area: ID | null;
  /** Whether the handles are the area's where the mask of the same clip could have them too. */
  first: boolean;
}

export const useHiddenInView = create<HiddenInView>(() => ({ clip: null, area: null, first: false }));
