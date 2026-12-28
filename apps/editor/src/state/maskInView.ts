/**
 * The clip whose mask has its handles in the picture: the one that the open section "Mask" of the
 * inspector is about. Nothing of it is in the project.
 */
import { create } from 'zustand';
import type { ID } from '@tandem/core';

export const useMaskInView = create<{ clip: ID | null }>(() => ({ clip: null }));
