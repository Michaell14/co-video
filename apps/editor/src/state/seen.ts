/**
 * Which picture is seen: the timeline's, or that of the file that is open in the source monitor over
 * it. The keys and buttons that play, step and mark mean the one that is seen.
 */

import { useMemo } from 'react';
import { fpsOf, type Asset, type Project } from '@tandem/core';
import type { Player } from '@tandem/engine';
import { sourceProject } from '../features/viewer/sourceProject';
import { currentSession, useProject, useSessionMeta } from '../session/hooks';
import type { Session } from '../session/session';
import { useUI } from './ui';

/**
 * The player of the picture that is seen: the source monitor's while it is open, else the timeline's.
 * Null for the moment in which the monitor is not there yet. A key does nothing then, which is better
 * than doing something to a timeline that is hidden.
 */
export function seenPlayer(session: Session | null = currentSession()): Player | null {
  if (!session) return null;
  return (useUI.getState().sourceAsset ? session.getMeta().monitor : session.player) ?? null;
}

export function useSeenPlayer(): Player | null {
  const { player, monitor } = useSessionMeta();
  const open = useUI((s) => s.sourceAsset !== null);
  return open ? monitor : player;
}

/** The file that is open in the source monitor, with its player and the project that shows it alone. */
export interface OpenFile {
  asset: Asset;
  player: Player;
  file: Project;
}

/** What is open in the source monitor, or null when the timeline is seen. */
export function openFile(session: Session | null = currentSession()): OpenFile | null {
  const { sourceAsset } = useUI.getState();
  const player = sourceAsset ? seenPlayer(session) : null;
  const file = player?.getProject();
  // Between one file and the next the player has still the one before.
  const asset = sourceAsset ? file?.assets[sourceAsset] : undefined;
  return player && file && asset ? { asset, player, file } : null;
}

/** The same for what is drawn of it: the file and the project that shows it. */
export function useOpenFile(): Pick<OpenFile, 'asset' | 'file'> | null {
  const id = useUI((s) => s.sourceAsset);
  const asset = useProject((p) => (id ? p.assets[id] : undefined));
  const settings = useProject((p) => p.settings);
  return useMemo(() => (asset ? { asset, file: sourceProject(asset, settings) } : null), [asset, settings]);
}

/** How many frames a second of the picture that is seen has. */
export function seenRate(): number {
  const session = currentSession();
  const project = openFile(session)?.file ?? session?.store.get();
  return project ? fpsOf(project.settings) : 30;
}
