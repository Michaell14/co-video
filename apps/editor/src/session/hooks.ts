import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Asset, Clip, Comment, ID, Project } from '@tandem/core';
import type { Player, PlayerState } from '@tandem/engine';
import { mayEdit } from '../state/access';
import { useUI } from '../state/ui';
import { offlineNotice } from '../state/media';
import type { Arrival } from './arriving';
import type { MediaStatus } from './mediaStore';
import type { RemotePeer } from './presence';
import { placesOfFiles, type ServerName } from './serverName';
import type { Session, SessionMeta } from './session';

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('No open project');
  return s;
}

/** Module-level handle on the open session for code that runs outside React (commands, shortcuts). */
let current: Session | null = null;
export const setCurrentSession = (s: Session | null): void => {
  current = s;
};
export const currentSession = (): Session | null => current;

export function useSessionMeta(): SessionMeta {
  const s = useSession();
  return useSyncExternalStore(s.subscribe, s.getMeta);
}

/** What the project's server is called in a sentence. It changes with the link to the project. */
export function useServerName(): ServerName {
  useSessionMeta();
  return useSession().serverName;
}

/** Select from the committed project. `select` should return a stable reference for unchanged data. */
export function useProject<T>(select: (p: Project) => T): T {
  const s = useSession();
  return useSyncExternalStore(s.store.subscribe, () => select(s.store.get()));
}

/**
 * The clips of the project that no track shows (`ProjectStore.hiddenClips`), the same list for as
 * long as it holds the same clips. The store tells its subscribers about the project it shows,
 * which these are not part of: so the document is watched, and looked at once a frame at most.
 */
export function useLostClips(): readonly Clip[] {
  const s = useSession();
  const [lost, setLost] = useState<readonly Clip[]>(() => s.store.hiddenClips());
  useEffect(() => {
    let frame = 0;
    const look = () => {
      frame = 0;
      const now = s.store.hiddenClips();
      setLost((was) =>
        was.length === now.length && was.every((c, i) => c.id === now[i].id && c.seqId === now[i].seqId)
          ? was
          : now,
      );
    };
    const later = ({ changed }: { changed: ReadonlyMap<unknown, unknown> }) => {
      // The server is asked every few seconds whether it has anything new, and mostly has not.
      if (changed.size) frame ||= requestAnimationFrame(look);
    };
    look();
    s.doc.on('afterTransaction', later);
    return () => {
      s.doc.off('afterTransaction', later);
      cancelAnimationFrame(frame);
    };
  }, [s]);
  return lost;
}

/** Like `useProject`, but sees the uncommitted drag preview when there is one. */
export function useLiveProject<T>(select: (p: Project) => T): T {
  const s = useSession();
  const preview = useUI((u) => u.preview);
  const committed = useSyncExternalStore(s.store.subscribe, () => s.store.get());
  return select(preview ?? committed);
}

export function useUndoState(): { canUndo: boolean; canRedo: boolean } {
  const s = useSession();
  useSyncExternalStore(s.store.subscribeUndo, () => s.store.undoVersion);
  return { canUndo: s.store.canUndo, canRedo: s.store.canRedo };
}

export function usePlayer(): Player | null {
  return useSessionMeta().player;
}

const IDLE_STATE: PlayerState = {
  playing: false,
  rate: 1,
  loop: false,
  range: null,
  within: null,
  quality: 'auto',
  muted: false,
  volume: 1,
  scrubbing: false,
  stepSound: true,
  falseColor: false,
  paired: false,
};

/** What the timeline's player is doing, or that of the source monitor (see `useSeenPlayer`). */
export function usePlayerState(of?: Player | null): PlayerState {
  const line = usePlayer();
  const player = of === undefined ? line : of;
  const subscribe = useCallback((fn: () => void) => (player ? player.subscribe(fn) : () => {}), [player]);
  return useSyncExternalStore(subscribe, () => (player ? player.getState() : IDLE_STATE));
}

/**
 * The current frame as React state. Re-renders on every frame while playing, so use it only in
 * small leaf components (timecode readouts); everything else should use `player.onFrame`.
 */
export function useFrame(of?: Player | null): number {
  const line = usePlayer();
  const player = of === undefined ? line : of;
  const [frame, setFrame] = useState(() => player?.getFrame() ?? 0);
  useEffect(() => {
    if (!player) return;
    setFrame(Math.floor(player.getFrame()));
    return player.onFrame((f) => setFrame(Math.floor(f)));
  }, [player]);
  return frame;
}

/** The current frame, updated only while paused or at most `hz` times a second while playing. */
export function useThrottledFrame(hz = 8): number {
  const player = usePlayer();
  const [frame, setFrame] = useState(() => Math.floor(player?.getFrame() ?? 0));
  const last = useRef(0);
  useEffect(() => {
    if (!player) return;
    setFrame(Math.floor(player.getFrame()));
    let trailing: ReturnType<typeof setTimeout> | undefined;
    const off = player.onFrame((f) => {
      const now = performance.now();
      clearTimeout(trailing);
      if (!player.getState().playing || now - last.current > 1000 / hz) {
        last.current = now;
        setFrame(Math.floor(f));
      } else trailing = setTimeout(() => setFrame(Math.floor(player.getFrame())), 1000 / hz);
    });
    return () => {
      off();
      clearTimeout(trailing);
    };
  }, [player, hz]);
  return frame;
}

export type { RemotePeer } from './presence';

/** The files others are sending at this moment, by asset (see `Arriving`). */
export function useArriving(): ReadonlyMap<ID, Arrival> {
  const { arriving } = useSession();
  return useSyncExternalStore(arriving.subscribe, arriving.get);
}

/** The same of one file: whoever shows that one alone is told of no other. */
export function useArrival(assetId: ID): Arrival | undefined {
  const { arriving } = useSession();
  return useSyncExternalStore(arriving.subscribe, () => arriving.get().get(assetId));
}

/**
 * The settings of a project as its timeline shows them (see `sameTimeline`): the same object until
 * one of those changes that it goes by.
 */
export function useTimelineSettings(settings: Project['settings']): Project['settings'] {
  const { fpsNum, fpsDen, width, height } = settings;
  return useMemo(() => settings, [fpsNum, fpsDen, width, height]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** The other people in the project, as `readPresence` made sense of what they announce. */
export function usePeers(): RemotePeer[] {
  const s = useSession();
  return useSyncExternalStore(s.peers.subscribe, s.peers.get);
}

/** Those of them who left a moment ago. */
export function useDeparted(): RemotePeer[] {
  const s = useSession();
  return useSyncExternalStore(s.departed.subscribe, s.departed.get);
}

/**
 * The colour of whoever wrote something: the one they have now if they are here, so that a person is one
 * colour wherever they are drawn, and else the one they had when they wrote it.
 */
export function useAuthorColor(authorId: string, then: string): string {
  const s = useSession();
  const { user } = useSessionMeta();
  const here = useSyncExternalStore(
    s.peers.subscribe,
    () => s.peers.get().find((p) => p.user.id === authorId)?.user.color,
  );
  return authorId === user.id ? user.color : (here ?? then);
}

export function useComments(): Comment[] {
  const s = useSession();
  return useSyncExternalStore(s.review.subscribe, s.review.get);
}

export function useMediaStatus(assetId: string): MediaStatus {
  const s = useSession();
  // The store makes a new one for a file when something about that file changes, and only then.
  return useSyncExternalStore(s.media.subscribe, () => s.media.get(assetId));
}

/** Why a file that is not here and that nobody is sending cannot be had, in words. */
export function useOfflineNotice(asset: Asset | undefined): string {
  const s = useSession();
  const meta = useSessionMeta();
  const { shared, user } = meta;
  const places = placesOfFiles(useServerName());
  const unreadable = useSyncExternalStore(
    s.media.subscribe,
    () => !!asset && s.media.get(asset.id).unreadable,
  );
  return useSyncExternalStore(s.peers.subscribe, () => {
    if (!asset) return 'Media offline: its file is no longer in the project';
    return offlineNotice(
      asset,
      places,
      shared ? [user.name, ...s.peers.get().map((p) => p.user.name)] : null,
      unreadable,
      mayEdit(meta),
    );
  });
}
