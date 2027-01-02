/**
 * Session: everything that exists while one project is open — the CRDT documents, their local
 * persistence, the network connection, presence, media storage and the player.
 */
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import {
  canComment,
  canEdit,
  canWriteDoc,
  colorAmong,
  everyClip,
  fpsOf,
  framesToSeconds,
  keptPlayhead,
  MAIN,
  newId,
  PRESENCE_TOO_FAST,
  ProjectStore,
  ReviewStore,
  sequenceEnd,
  type Asset,
  type ControlMessage,
  type DocKind,
  type Edit,
  type ID,
  type OpenStep,
  type PresenceNews,
  type PresenceState,
  type PresenceUser,
  type Project,
  type ProjectInfo,
  type Role,
} from '@tandem/core';
import {
  NO_CLEAR_PROXY,
  Player,
  probeFile,
  proxySize,
  SpeechFinder,
  type MediaLocation,
  type MediaResolver,
} from '@tandem/engine';
import { ACCESS_NAME, mayEdit, refusalNotice, refuseEdit } from '../state/access';
import { hiddenInFile, PLACED_ON_OTHER } from '../state/hiding';
import { Loudness } from '../state/loudness';
import {
  followSequences,
  goToPeer,
  playheadAfter,
  selectedElsewhere,
  showsTheSame,
} from '../state/sequences';
import { watchReplaced } from '../state/replaced';
import { sayPartUnread } from '../state/partUnread';
import { sayDone } from '../state/sayDone';
import { watchTaken } from '../state/takenAway';
import { noticeOf, trackChanges } from '../state/told';
import { useUI, type SeqLevel } from '../state/ui';
import { confirm } from '../ui/confirm';
import { toast } from '../ui/core';
import { chooseAccess, claimedRole, entryFate, isRole, type Verdict } from './access';
import {
  ApiError,
  canRecogniseServers,
  homeServer,
  isDeleted,
  isHosted,
  isRefusal,
  NotReached,
  serverAt,
  serverOf,
  type Server,
  type Trouble,
} from './api';
import { moveDrafts } from '../features/collab/drafts';
import { retimeView, withFrameRate } from '../features/inspector/frameRate';
import { importReports, refusalOf, type Flawed, type ImportOutcome } from '../features/library/importReport';
import { assetsUsedBy } from '../features/library/pool';
import { TimelineMedia } from '../features/timeline/mediaCache';
import { NO_FILE } from '../features/viewer/sourceProject';
import { Arriving } from './arriving';
import { deletions } from './deletions';
import { Departed } from './departed';
import { DeviceCopy } from './deviceCopy';
import type { Kept } from './docStorage';
import { importedAt, madeAt } from './imported';
import { guardLeaving, type Stake } from './leaving';
import type { ProjectLink } from './links';
import { inTurn } from './inTurn';
import { broughtBack, LostAssets } from './lostAssets';
import {
  copyAllProjectMedia,
  MediaStore,
  moveProjectMedia,
  type SaveResult,
  type TransferResult,
} from './mediaStore';
import { holdOpen, moves, oneAtATime } from './moves';
import { ownServer, serverOfOwn } from './ownServer';
import {
  answers,
  publishPlace,
  whereabouts,
  type PlaceState,
  type PublishPlace,
  type Whereabouts,
} from './place';
import { fitPoster } from './poster';
import { News, type Item } from './news';
import { Outgoing } from './outgoing';
import { displayName, PeerList, published } from './presence';
import { arrived, createProject, deleteLocalProject, deleteMoved, mergeStored, storedDoc } from './projects';
import { getUser, isPoster, ownsProject, registry, setUser, type ProjectEntry } from './registry';
import { availabilityOf, tooLargeNotice, turnedAwayNotice } from './saving';
import { makeInvite } from './invite';
import { Live } from './live';
import { COPIES_OF_OTHERS_MAX, withinRoom } from './roomHere';
import { atStart, cannotReach, nameServer, type ServerName } from './serverName';
import { NEEDS_NEWER_VERSION, SyncProvider, type SyncStatus } from './sync';
import { keepUploads, repointEdits, soonestFirst, TransferQueue, type Transfer } from './transfers';
import { Unstored } from './unstored';
import { copyOfProject } from './whole';

type Listener = () => void;

/** What a session is opened with beside the project's id: what the link to it says. */
export type OfferedLink = Pick<ProjectLink, 'token' | 'server' | 'serverId' | 'by'>;

/**
 * Why a project cannot be opened from the link alone, where waiting would not help.
 *
 *  - `incomplete-link`: the link does not say which server the project is on.
 *  - `other-computer`: it leads to another server than the one the project was shared from.
 *  - `needs-https`: this page came over plain HTTP, where no server can be recognised.
 */
export type DeniedBy = 'incomplete-link' | 'other-computer' | 'needs-https';

export interface SessionMeta {
  role: Role;
  status: SyncStatus;
  /**
   * The server this project is on answers; for a project that is not shared, the one it would be
   * published to.
   */
  online: boolean;
  /**
   * What the server of a shared project was found to be instead of there, when it was last asked
   * (`Server.trouble`). Null while it answers. The home server is only ever online or not.
   */
  away: Trouble | null;
  /** Whether a project that is not shared could be from here, and what is missing if not. */
  place: PlaceState;
  /** The address other people reach the server at, as it last said: a link made with another is stale. */
  publicUrl: string | null;
  /**
   * What the server holds can be asked for. False while contact with one that has to show who
   * it is does not hold; the home server is always asked.
   */
  contact: boolean;
  /** The project is shared (has a server-side room). */
  shared: boolean;
  /** Remote state has been merged at least once since connecting. */
  synced: boolean;
  /**
   * The server may be without something that was done here, though it has had the time to say that
   * it has it (`SyncProvider.behind`). An open connection says nothing about it: one that has died
   * without a word stays open for a while.
   */
  behind: boolean;
  player: Player | null;
  /** The player of the source monitor, once a file has been opened in it. */
  monitor: Player | null;
  user: PresenceUser;
  denied: boolean;
  /** With `denied`: the reason, when it is the link or this page and not the server. */
  deniedBy: DeniedBy | null;
  /** The project goes on under this id, which its server gave it, and this session is leaving. */
  movedTo: string | null;
  /** The project was taken off the project list: its link was refused and nothing of it is here. */
  unlisted: boolean;
  /**
   * The server has said that the project was deleted by its owner: nothing of it is left there,
   * and no link to it is taken again. With `denied`, nothing of it is on this device either.
   */
  deleted: boolean;
  /**
   * The server refused this project's link and it is kept aside: the project runs as a local one
   * until the person has the link tried again (`retryLink`) or lets go of it (`forgetLink`). Holds
   * the access that link gave; null when no link is waiting.
   */
  refusedLink: Role | null;
  /** The server accepts our link but has no place for us right now; we keep trying. */
  busy: boolean;
  /**
   * Why changes made here are not reaching the server although the project is shared, as a sentence
   * for the person: the server closed the connection because the project has reached the size it
   * allows, for example. Null while saving works.
   */
  notSaving: string | null;
  /**
   * The server has what is done here and passes it on, but cannot write it to its disk at present:
   * that is full, for example. Once the server ends, only the devices of the people have it.
   */
  unwritten: boolean;
  /**
   * Whether what was done is stored on this device. `failed` holds until all of it is, and is tried
   * again all the while; `noRoom` says that it failed because the device is full.
   */
  kept: Kept;
  noRoom: boolean;
  /**
   * What is stored of the project on this device was not handed over (`unread`), or the browser has
   * nothing of it any more although it is on the project list (`empty`). There is nowhere else to
   * have it from, so there is nothing to show, and an empty project would look like one that lost
   * everything.
   */
  unread: 'unread' | 'empty' | null;
  /**
   * The project was deleted from this device in another tab, and is not on a server either. This
   * tab holds what there was of it until the person has said what is to become of that. It may be in
   * the bin: `registry.binned` says so.
   */
  offDevice: boolean;
  /**
   * The same of a project that is on a server: it goes on from there, and nothing that is done here
   * is stored on this device any more.
   */
  leftDevice: boolean;
  /** Preview from proxy media where it exists (a per-device preference). */
  proxies: boolean;
  /**
   * The project was changed by a newer version of Tandem (`ProjectStore.newer`): it is shown as
   * far as this version reads it, and nothing in it can be changed from here, whatever the role.
   */
  newer: boolean;
}

/** This device does not take what this person does in the project. */
const isRefusedHere = (m: SessionMeta): boolean =>
  (m.kept === 'failed' || m.leftDevice) && isShown(m) && canComment(m.role);

/** There is a server that has what was done here, or has it in a moment as with every change. */
const isWithServer = (m: SessionMeta): boolean =>
  m.shared && m.status === 'connected' && m.notSaving === null && !m.unwritten && !m.behind;

/**
 * What this person did is stored nowhere: this device does not take it, and no server has it. A
 * change that is on its way to the server for a moment does not count, or this would come and go
 * with every one. Whether the project can be left goes by the stricter `Session.isConfirmed`.
 */
export const isUnkept = (m: SessionMeta): boolean => isRefusedHere(m) && !isWithServer(m);

/** The project is there to work on, and no screen stands in its place that has something to say of it. */
export const isShown = (m: SessionMeta): boolean => !m.unread && !m.offDevice && !m.denied && !m.movedTo;

/**
 * What a session could not store under the id its project has gone to, by that id, for the session
 * that opens it there: see `Session.carryDocs`.
 */
const alongInMemory = new Map<string, Record<DocKind, Uint8Array>>();
guardLeaving(() => (alongInMemory.size ? 'saving' : null));

const PROXY_PREF = 'tandem.proxies';
/** How long somebody who leaves the project waits for the server to say that it has the last change. */
const CONFIRM_MS = 1500;
/** How long the server gets to say what a token is worth before the attempt counts as failed. */
const ACCESS_TIMEOUT_MS = 8000;
/** A copy thrown away twice in this time is not being repaired by reloading it; see `discardLocalCopy`. */
const DISCARD_AGAIN_MS = 60_000;
const discarded = new Map<string, number>();
/**
 * How long changes from others have to stay away before clips they left on top of each other are
 * moved apart. A collaborator's undo arrives as several updates, and the first of them is not yet
 * the project they mean.
 */
const OVERLAPS_SETTLE_MS = 400;
/** How long after the server passed over a presence update the state is said again. */
const PRESENCE_REPEAT_MS = 1000;
/** Two rooms that lose their place within this time lost it to the same cause. */
const WAITING_TOGETHER_MS = 10_000;

/** The server's answer about a link whose project is no more: see `Session.projectDeleted`. */
type Deleted = 'deleted';

const DISPLACED =
  'This project is full, and your place went to someone with more access. Rejoining as soon as there is room…';
/** What is said while the server cannot write a project to its disk. */
export const unwrittenNotice = ({ full }: ServerName): string =>
  `${atStart(full)} cannot save this project right now. Its disk may be full. Changes still reach everybody who is here, but they are not safe until it can.`;
const deletedFrom = ({ full }: ServerName): string => `This project was deleted from ${full} by its owner.`;
/** Of a copy that goes on without a server: that it stays here is said only where this device takes it. */
const yourCopy = (m: SessionMeta, what: string): string =>
  isRefusedHere(m) ? ` Your copy ${what}.` : ` Your copy stays on this device and ${what}.`;
const INCOMPLETE_LINK =
  'This link is not complete: the part that says whose computer the project is on is missing. Ask for it again and copy all of it.';
const OTHER_COMPUTER =
  'This link leads to another computer than the one this project was shared from. Nothing was sent and nothing was changed.';
const NO_ROOM_TO_PUBLISH =
  'This project could not be shared: for that this device has to store it a second time for a moment, and could not. Is there room left on it? Nothing was changed.';
const NO_ROOM_TO_JOIN =
  'There is no room on this device for a copy of this project as it is now, so it was not joined. Nothing was changed.';

/** Why a project cannot be published right now, for whoever asked for it all the same. */
const NOT_PUBLISHED: Record<Exclude<PlaceState, 'ready' | 'away'>, string> = {
  none: 'This editor is not connected to a server to share from.',
  ask: 'This editor is not connected to your computer. Connect first.',
  refused: 'The browser does not let this page reach your computer.',
  key: 'Only the person who runs this server can share new projects from it.',
  closed: 'This server does not take new projects.',
};

/** How often a server that somebody is waiting for is looked for. */
const LOOK_FOR_SERVER_MS = 3000;
/** How long the first look at a server that let a request fail waits for the next; it grows from there. */
const CHECK_AGAIN_MS = 1000;
/** Contact that was regained this short a while ago and is lost again was not lost by chance. */
const STEADY_MS = 10_000;

/** `player` is heard now, so `other` is not. */
function oneSounds(player: Player, other: Player | null): void {
  const { playing, scrubbing } = player.getState();
  if (playing || scrubbing) other?.pause();
}

/**
 * Mark every asset of a project document as not uploaded. A project that is about to be published
 * is new to its server. One that was shared before (its link was refused, or its owner deleted
 * the project) still says of its files what was true of the server it came from, and nobody
 * uploads a file that is said to be there already.
 */
function forgetUploads(doc: Y.Doc): void {
  const store = new ProjectStore(doc);
  const uploaded = Object.values(store.get().assets).filter((a) => a.uploaded);
  const edits: Edit[] = uploaded.map((a) => ({ op: 'updateAsset', id: a.id, patch: { uploaded: false } }));
  if (edits.length) store.commit(edits, { undoable: false });
  store.destroy();
}

interface ImportOptions {
  folderId?: string | null;
  step?: OpenStep;
  beside?: Pick<ImportOutcome, 'total' | 'refused'>;
}

function readProxyPref(): boolean {
  try {
    return localStorage.getItem(PROXY_PREF) !== '0';
  } catch {
    return true;
  }
}

/** How many files of an import are read at the same time. Each is a decoder and a picture in memory. */
const READ_AT_ONCE = 3;

export class Session {
  readonly doc = new Y.Doc();
  readonly reviewDoc = new Y.Doc();
  readonly store: ProjectStore;
  readonly review: ReviewStore;
  readonly awareness: Awareness;
  /** The other people in the project. */
  readonly peers: PeerList;
  /** Those of them who left a moment ago, and may be back in another. */
  readonly departed: Departed;
  /** The files others are sending to the server right now. */
  readonly arriving: Arriving;
  /** What each of them did to the project that the others are to know. */
  private readonly news: News;
  readonly media: MediaStore;
  /** Filmstrip and waveform caches for the timeline. */
  readonly thumbs: TimelineMedia;
  /** Whether the server has said that it has everything this client made, of the project and its comments. */
  readonly settled = new Live(false);
  /**
   * Who knows where in the files somebody speaks, for music that goes down for it: the one the
   * player asks, whatever is drawn of it asks, and an export begins with. Each file is listened to
   * once, and only when somebody asks for it.
   */
  readonly speech: SpeechFinder;
  /** How loud the whole video is, once somebody has asked for it. */
  readonly loudness: Loudness;
  /** The token this session talks to the server with. */
  token: string | null = null;
  /** Called when the local copy was thrown away and the project has to be opened afresh. */
  onReload: () => void = () => {};
  /** Called when the server has judged the link this session was opened with. */
  onLinkJudged: () => void = () => {};
  /**
   * Called when the project was published in another tab, and so has another id: with that, once
   * everything this tab had of it is there as well.
   */
  onMoved: (to: string) => void = () => {};
  /**
   * End a voiceover that is being recorded into the project and put it there: asked before the
   * project goes to another place or is no longer shown. Null when there is none.
   */
  finishTake: () => Promise<void> | null = () => null;

  /** The token of the link this session was opened with, until the server has had its say on it. */
  private offered: string | null = null;
  /**
   * Where that link says the project is, until then. Only the hosted editor's links say it. One
   * that gives no address this page may go to says all the same which server its token is for.
   */
  private named: { server: string | null; serverId: string } | null = null;
  /** Who made the link, by what it says. */
  private by: string | null = null;
  /** Whose server the project was last known to be on. */
  private lastSeen: Whereabouts | null = null;
  /** The server the project is on, from when it has accepted a link of ours. */
  private at: Server | null = homeServer();
  private stopFollowingServer: () => void = () => {};
  /** What the project list said about link and server when this session last went by it. */
  private runsOn = '';
  /** The person agreed that this copy, which was never on that server, is merged with what is there. */
  private joining = false;
  /** The rooms whose connection is open. */
  private readonly openRoom = new Set<DocKind>();
  /** The server contact was lost with while a room is open, and that is being asked who it is. */
  private checking: Server | null = null;
  /** When that server last answered, and how long it was left alone before it was asked. */
  private regainedAt = -Infinity;
  private leftAlone = 0;
  /** Looking for the place to publish to is under way. */
  private looking: Promise<void> | null = null;
  /** The id this project goes on under. From then on the project list is not written from here. */
  private moved: string | null = null;
  /** What this tab alone had of it is being taken there, until all of it is. */
  private carrying: Promise<void> | null = null;
  private carried = false;
  /** Everything there is on this device has been read, and the server may be asked for the rest. */
  private opened = false;
  /** Says to other tabs that this one has the project open. */
  private letGo: () => void;
  private meta: SessionMeta;
  private listeners = new Set<Listener>();
  private device: DeviceCopy | null = null;
  /**
   * Where the playhead stood when the drag in flight began, and on what. `left` is where the last
   * step of the drag has left it: standing anywhere else, it was taken there on purpose.
   */
  private rested: { on: Project; frame: number; left: number } | null = null;
  private providers: SyncProvider[] = [];
  private unsubs: (() => void)[] = [];
  private registryTimer: ReturnType<typeof setTimeout> | null = null;
  private presenceTimer: ReturnType<typeof setTimeout> | null = null;
  /** Set while the state is due to be said again because the server passed an update over. */
  private presenceRepeat: ReturnType<typeof setTimeout> | null = null;
  private pendingPresence: Partial<PresenceState> = {};
  /**
   * What this client announces of itself. Every announcement is made from this copy and never from
   * what the room holds for us, which anyone in it can have written over.
   */
  private presence: PresenceState;
  private mediaTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  /** The imports whose files are still being read. */
  private readonly importing = new Set<Promise<unknown>>();
  /** What the person is told of imported files that this device did not take. */
  private readonly unstored = new Unstored({
    busy: () => this.importing.size > 0 || this.media.saving,
    holds: (id, result) => this.lacksCopy(id, result),
    say: (text, files, result) =>
      result === 'part' ? sayPartUnread(this, text, files) : toast(text, 'error'),
    shared: () => this.meta.shared,
  });
  /** Aborted when the session closes, so that no request and no work somebody has asked for outlives it. */
  readonly closing = new AbortController();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private overlapsTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly lostAssets: LostAssets;
  private reconnectDelay = 2000;
  private connecting = false;
  private probing = false;
  private reloading = false;
  /** The server rejected this link (bad token, deleted project): retrying will not help. */
  private refused = false;
  /**
   * Set once the server has said that the project was deleted by its owner (see `projectDeleted`):
   * whether the card of the copy this device keeps is to say so.
   */
  private deleted: { notice: boolean } | null = null;
  /** The project list held this project when this session last looked. */
  private listed = false;
  /**
   * The project left the project list while this session had it open: another tab deleted it
   * from this device. Its databases and its media go once this session lets go of them, and it
   * writes nothing to either any more. A shared project goes on without them; see `meta.offDevice`
   * for one that is not. One in the bin keeps both, and gets what this session had not stored yet.
   */
  private offDevice = false;
  /** This session has said that whoever deletes the project's files may. */
  private hasLetGo = false;
  /** The person asked for the link that is kept aside to be tried again. */
  private retrying = false;
  /** The server's latest answer about this project: among other things, how its documents stand. */
  private answer: ProjectInfo | null = null;
  /** Rooms whose connection keeps being refused, until the server has been asked why. */
  private readonly turnedDown = new Set<DocKind>();
  /** Rooms this client is waiting for a place in, and when it was last told that it is. */
  private readonly waiting = new Set<DocKind>();
  private waitingSaidAt = -Infinity;
  /** The documents that the server cannot write to its disk at present. */
  private readonly unwritten = new Set<DocKind>();
  /** Why each document is not reaching the server; `meta.notSaving` shows the project's first. */
  private readonly unsaved: Record<DocKind, string | null> = { project: null, review: null };
  /** Notices of that kind already shown: each is said once, not at every attempt to connect. */
  private readonly told = new Set<string>();
  /**
   * What the server has not said yet that it has: something that is stored on this device, or
   * something that was done in this tab and may be nowhere else. Losing the connection does not
   * change it, for whoever has done nothing since loses nothing.
   */
  private owing: 'nothing' | 'stored' | 'done' = 'nothing';
  private readonly transfers: TransferQueue;
  /** What the others are told of the files this person sends. */
  private readonly outgoing = new Outgoing({
    status: (id) => this.media.get(id),
    there: (id) => !!this.store.get().assets[id]?.uploaded,
    say: (uploads) => this.setPresence({ uploads }),
  });
  /** When this person came into the project, for the others: see `PresenceState.since`. */
  private since = Date.now();
  /** The people `takeColor` has gone by, and their colours. */
  private colorsSeen = '';
  /** Assets the server is known to hold, to notice the moment it holds one more. */
  private readonly uploaded = new Set<string>();
  /**
   * Assets the server said it does not hold when it was asked itself, the project not knowing them
   * to be uploaded. Such an answer stands only while the project agrees with it; see `noteUploads`.
   */
  private readonly notHeld = new Set<string>();
  private assetsSeen: Project['assets'] | null = null;
  /** The timeline this client last said it is on (see `announceSequence`). */
  private announcedSeq: string = MAIN;

  private constructor(readonly id: string) {
    this.letGo = holdOpen(id);
    this.store = new ProjectStore(this.doc);
    // What somebody adds to either document is signed with one number, the one presence goes by, so
    // the others can tell who did it (`authorOf`).
    this.reviewDoc.clientID = this.doc.clientID;
    this.review = new ReviewStore(this.reviewDoc);
    for (const doc of [this.doc, this.reviewDoc])
      doc.on('update', (_update: Uint8Array, origin: unknown) => {
        if (origin instanceof SyncProvider || this.owing === 'done') return;
        this.owing = this.device?.isFrom(origin) ? 'stored' : 'done';
        this.noteBehind();
      });
    this.lostAssets = new LostAssets(this.store);
    this.awareness = new Awareness(this.doc);
    this.peers = new PeerList(this.awareness);
    this.departed = new Departed(this.peers);
    this.arriving = new Arriving(this.peers);
    this.news = new News(
      this.peers,
      (news) => {
        // Not with the rest a moment later: it is to be there before what it is about. And without
        // the rest, which can come of that change: whoever follows this person out of a compound
        // clip before they hear that it was removed is never told that it was.
        this.presence = { ...this.presence, news };
        this.announce();
      },
      (who, item) => this.showNews(who, item),
    );
    this.media = new MediaStore(id);
    this.thumbs = new TimelineMedia(this.previewResolver());
    this.speech = new SpeechFinder(this.thumbs.library);
    this.loudness = new Loudness({
      project: () => this.store.get(),
      library: this.thumbs.library,
      speech: this.speech,
    });
    this.transfers = new TransferQueue((t) =>
      t.kind === 'upload'
        ? this.media.upload(t.assetId, this.store.get().assets[t.assetId]?.mime ?? '')
        : t.kind === 'download'
          ? this.media.download(t.assetId, this.store.get().assets[t.assetId]?.size)
          : this.confirmUpload(t.assetId),
    );
    this.meta = {
      role: 'owner',
      status: 'offline',
      online: false,
      away: null,
      place: isHosted() && !ownServer.get() ? 'none' : 'away',
      publicUrl: null,
      contact: !isHosted(),
      shared: false,
      synced: false,
      behind: false,
      player: null,
      monitor: null,
      user: getUser(),
      denied: false,
      deniedBy: null,
      movedTo: null,
      unlisted: false,
      deleted: false,
      refusedLink: null,
      busy: false,
      notSaving: null,
      unwritten: false,
      kept: 'saved',
      noRoom: false,
      unread: null,
      offDevice: false,
      leftDevice: false,
      proxies: readProxyPref(),
      newer: this.store.newer,
    };
    this.unsubs.push(
      guardLeaving(
        () => this.unsavedHere(),
        // On a line that is well the server has it in a moment, and there is nothing to ask.
        async () => void (isWithServer(this.meta) && (await this.whenSettled(CONFIRM_MS))),
      ),
      guardLeaving(() => (!this.canEdit && this.unsavedHere() === 'unsaved' ? 'comments' : null)),
      guardLeaving(() => this.uploading()),
    );
    this.presence = {
      user: this.meta.user,
      since: this.since,
      role: this.meta.role,
      playhead: 0,
      playing: false,
      selection: [],
      cursor: null,
      dragging: null,
      page: 'edit',
    };
  }

  /** Where the player and the timeline thumbnails read media: proxies allowed. */
  private previewResolver(): MediaResolver {
    const found = this.media.resolver(
      (assetId) => !!this.store.get().assets[assetId]?.uploaded,
      // HDR sources are decoded at full bit depth; an 8-bit proxy would throw that away.
      (assetId) => this.meta.proxies && !this.store.get().assets[assetId]?.hdr,
    );
    return async (assetId) => this.withEnds(assetId, await found(assetId));
  }

  /** A file that was cut off is opened with the word of where it ends, which was found out at its import. */
  private withEnds(
    assetId: string,
    found: MediaLocation | null,
    asset: Asset | undefined = this.store.get().assets[assetId],
  ): MediaLocation | null {
    const { videoEnds: video, audioEnds: audio } = asset ?? {};
    return found && (video !== undefined || audio !== undefined)
      ? { ...found, ends: { video, audio } }
      : found;
  }

  /**
   * Where exports and stills read media: always the originals. An export waits for a server that is
   * out of reach for a moment instead of leaving gaps where its files belong. So it is told of a file
   * that is on one also while contact is lost, and asks for it through that server, which is sent
   * nothing before it has shown who it is.
   *
   * What is exported is the project as it was when it began. A file that somebody takes out of the
   * project after that is still in it, and is on the server for days yet.
   */
  exportResolver(): MediaResolver {
    const were = this.store.get().assets;
    const assetOf = (assetId: string) => this.store.get().assets[assetId] ?? were[assetId];
    const uploaded = (assetId: string): boolean => !!assetOf(assetId)?.uploaded;
    const now = this.media.resolver(uploaded);
    return async (assetId) => {
      const found = await now(assetId);
      const { token, at } = this;
      const asset = assetOf(assetId);
      if (found || !at?.explicit || !token || !uploaded(assetId)) return this.withEnds(assetId, found, asset);
      return this.withEnds(assetId, { url: at.mediaUrl(this.id, assetId, token), fetch: at.fetch }, asset);
    };
  }

  // ─────────────────────────────────────────────────────────────── proxies ──

  /** Whether a proxy would help: a local SDR video noticeably larger than a preview. */
  canProxy(asset: Asset): boolean {
    return (
      asset.kind === 'video' &&
      !asset.hdr &&
      this.media.get(asset.id).local &&
      proxySize(asset.width, asset.height) !== null
    );
  }

  async createProxy(assetId: string): Promise<boolean> {
    const asset = this.store.get().assets[assetId];
    if (!asset || !this.canProxy(asset)) return false;
    return this.media.buildProxy(assetId);
  }

  /** Queue proxies for every asset that would benefit and has none. Returns how many were queued. */
  createProxies(): number {
    let n = 0;
    for (const asset of Object.values(this.store.get().assets)) {
      const st = this.media.get(asset.id);
      if (!this.canProxy(asset) || st.proxy || st.proxying !== null) continue;
      if (st.proxyError === NO_CLEAR_PROXY) continue;
      void this.media.buildProxy(asset.id);
      n++;
    }
    return n;
  }

  setProxies(on: boolean): void {
    if (on === this.meta.proxies) return;
    try {
      localStorage.setItem(PROXY_PREF, on ? '1' : '0');
    } catch {
      // Private mode: the choice lasts for this session only.
    }
    this.setMeta({ proxies: on });
    for (const id of Object.keys(this.store.get().assets))
      if (this.media.get(id).proxy) this.refreshMedia(id);
  }

  private refreshMedia(assetId: string): void {
    // First what the player's mixer asks where somebody speaks: it asks again at once.
    this.thumbs.refresh(assetId);
    this.speech.forget(assetId);
    this.loudness.arrived(assetId);
    for (const player of this.players()) player.refreshAsset(assetId);
  }

  /**
   * Follow what the project says about uploads. When the server comes to hold an asset this device
   * has no copy of (a collaborator's upload finished), the engine has to ask for it again: all it
   * was ever told is that it is unavailable. And what the server said of an asset when asked
   * directly stops counting once the project has moved on from that moment.
   */
  private noteUploads(): void {
    const assets = this.store.get().assets;
    if (assets === this.assetsSeen) return;
    const first = this.assetsSeen === null;
    this.assetsSeen = assets;
    // The server's "no" is as old as the moment it was given. An asset that has been flagged since,
    // or has left the project, may come back unflagged (a restored version, an undo) with the file
    // long on the server, so that answer is not kept for it: the server is asked again then.
    for (const id of this.notHeld) if (assets[id]?.uploaded !== false) this.notHeld.delete(id);
    for (const a of Object.values(assets)) {
      // A flag can go back (an undo, a restored version). The engine is told "unavailable" in the
      // meantime, so the next time the flag is set counts as news again.
      if (!a.uploaded) this.uploaded.delete(a.id);
      if (!a.uploaded || this.uploaded.has(a.id)) continue;
      this.uploaded.add(a.id);
      if (!first && !this.media.get(a.id).local) this.refreshMedia(a.id);
    }
    this.media.noteAssets(assets, this.meta.shared);
    if (this.offDevice && this.meta.shared) this.leaveDeviceOnceUploaded();
  }

  /**
   * A frame rate changed by someone else (their edit, their undo, a version they restored) re-times
   * the project under what this device counts in frames. Its playhead, marked range and zoom follow
   * by the same ratio, as they do for whoever made the change (see features/inspector/frameRate.ts),
   * so this view stays on the same moment of the programme. Changes made here are not followed
   * twice: only transactions that came from outside count.
   */
  private followFrameRate(): void {
    // Kept per transaction: one that a listener starts while another is being wound up begins
    // before that one has ended.
    const pending = new WeakMap<Y.Transaction, { fps: number; frame: number | null; path: SeqLevel[] }>();
    const onBefore = (tr: Y.Transaction): void => {
      // A document that is still empty is being loaded, not re-timed.
      if (tr.local || this.store.isEmpty()) return;
      pending.set(tr, {
        fps: fpsOf(this.store.get().settings),
        frame: this.meta.player?.getFrame() ?? null,
        path: useUI.getState().seqPath,
      });
    };
    // Registered after the store's own listener, so the player has the re-timed project by now. It
    // may have pulled the playhead inside a sequence of fewer frames: hence the frame from before.
    // The change may also have taken away the compound clip that was open (a version restored
    // without it): the person is on the main timeline then, at the frame they had left it at.
    const onAfter = (tr: Y.Transaction): void => {
      const before = pending.get(tr);
      if (!before) return;
      const k = fpsOf(this.store.get().settings) / before.fps;
      if (Math.abs(k - 1) > 1e-9) retimeView(this, k, playheadAfter(before.frame, before.path));
    };
    this.doc.on('beforeTransaction', onBefore);
    this.doc.on('afterTransaction', onAfter);
    this.unsubs.push(() => {
      this.doc.off('beforeTransaction', onBefore);
      this.doc.off('afterTransaction', onAfter);
    });
  }

  /**
   * A lock puts a track's clips out of reach of every edit, so they do not stay selected either:
   * not when the track is locked under them, and not as the linked partner of a clip that is free.
   * Nor does a clip that has left the open timeline for another one: someone made a compound clip
   * of it, or took apart the one it was in. Returns true when it had to change the selection.
   */
  private keepSelectionUnlocked(): boolean {
    const p = this.store.get();
    const { selection, selectedTransition, set } = useUI.getState();
    const away = new Set(selectedElsewhere(p, selection));
    const free = selection.filter((id) => !p.tracks[p.clips[id]?.trackId]?.locked && !away.has(id));
    // A selected transition is one of a clip, and goes with it.
    const cut = selectedTransition !== null && selectedElsewhere(p, [selectedTransition.clipId]).length > 0;
    if (cut) set({ selectedTransition: null });
    if (free.length === selection.length) return false;
    set({ selection: free });
    return true;
  }

  /**
   * Say which timeline this person is on, when that has changed. Their playhead and their pointer
   * on the timeline count in its frames, so everyone else has to know which it is to draw them.
   */
  private announceSequence(): void {
    const seq = this.store.looking();
    if (seq === this.announcedSeq) return;
    this.announcedSeq = seq;
    this.setPresence({ seq: seq === MAIN ? undefined : seq });
  }

  /**
   * Following someone begins where they are: on the timeline they have open, at their playhead.
   * It begins here, the moment it is asked for by whatever control, so that the timeline is theirs
   * before anything seeks to a frame of it; the viewer keeps to them from then on.
   */
  private joinFollowed(clientId: number | null): void {
    const peer = clientId === null ? undefined : this.peers.get().find((p) => p.clientId === clientId);
    if (peer) goToPeer(this, peer);
  }

  /** The store says whether the project is of a layout this version does not write: keep it in `meta`. */
  private noteNewer(): void {
    if (this.store.newer !== this.meta.newer) this.setMeta({ newer: this.store.newer });
  }

  /**
   * Whether a change was read from this device, where another tab has stored it: this person's own
   * doing, in a project that is not shared. Tabs with a shared one have it from the server.
   */
  isFromTab(origin: unknown): boolean {
    return !!this.device?.isFrom(origin);
  }

  /**
   * Two people can each put a clip on the same frames of a track at the same moment, and both
   * arrive. Whoever may edit then moves apart what is theirs to move (`resolveOverlaps`): once
   * the changes of others have stopped coming in for a moment, not on the first of them.
   */
  private watchOverlaps(): void {
    const onUpdate = (_update: Uint8Array, origin: unknown): void => {
      if (origin instanceof SyncProvider || this.isFromTab(origin)) this.scheduleOverlaps();
    };
    this.doc.on('update', onUpdate);
    this.unsubs.push(() => this.doc.off('update', onUpdate));
  }

  private scheduleOverlaps(): void {
    if (this.destroyed) return;
    if (this.overlapsTimer) clearTimeout(this.overlapsTimer);
    this.overlapsTimer = setTimeout(() => {
      this.overlapsTimer = null;
      if (!this.canEdit) return;
      const back = this.lostAssets.bringBack();
      if (back.length) toast(broughtBack(back));
      // Only those who are here can move a clip, so the choice is made among them: this session and
      // everyone presence shows with a role that edits. Without a server it is the other tabs of
      // this browser that have the project open. With one, a tab that has lost its connection hears
      // of nothing, and is not waited for.
      const editors = this.peers.get().filter((peer) => canEdit(peer.role));
      const was = this.store.get();
      const moved = this.store.resolveOverlaps([
        this.doc.clientID,
        ...(this.meta.shared ? [] : (this.device?.tabs.others ?? [])),
        ...editors.map((peer) => peer.clientId),
      ]);
      // One session moves them, and everybody who edits is told: it may be the clip of any of them.
      if (moved) this.tell({ kind: 'moved', ids: trackChanges(was, this.store.get()) });
    }, OVERLAPS_SETTLE_MS);
  }

  // ───────────────────────────────────────────────────────────── lifecycle ──

  /**
   * Open a project. Aborting `cancel` closes the session, also while it is still opening: whatever
   * it was waiting for is then dropped instead of being carried through for a project nobody has
   * open any more.
   */
  static async open(id: string, link: OfferedLink | null, cancel?: AbortSignal): Promise<Session> {
    const session = new Session(id);
    cancel?.addEventListener('abort', () => session.destroy());
    await session.init(link);
    return session;
  }

  private async init(link: OfferedLink | null): Promise<void> {
    await arrived(this.id);
    if (this.destroyed) return;
    const device = this.openDevice();
    const isRead = await device.whenRead();
    if (this.destroyed) return;
    this.takeUp();

    // A link is a claim until the server confirms it. Until then the session runs on what this
    // device already knows: the stored token and the role it was last confirmed to carry.
    const entry = registry.get(this.id);
    this.listed = entry !== undefined;
    this.unsubs.push(registry.subscribe(() => this.followList()));
    this.unsubs.push(moves.subscribe(() => this.followMove()));
    const stored = entry?.token ?? null;
    const urlToken = link?.token ?? null;
    this.offered = urlToken && urlToken !== stored ? urlToken : null;
    if (urlToken && link?.serverId) this.named = { server: link.server, serverId: link.serverId };
    this.by = link?.by ?? null;
    // In the hosted editor a copy that is here is not joined to anything before the person agrees.
    const mine = entry !== undefined || (isHosted() && !this.store.isEmpty());
    this.token = stored ?? (mine ? null : this.offered);
    this.noteEntry();
    this.meta = {
      ...this.meta,
      // Nobody but the server can vouch for a role, so one that was never confirmed counts as the
      // least: a viewer who opens a cached project offline must not get an editor's tools.
      role: stored ? (entry?.role ?? claimedRole(stored) ?? 'viewer') : this.token ? 'viewer' : 'owner',
      shared: this.token !== null,
      // There is nothing to have from a server yet, and of a project that is only here there never is.
      contact: !isHosted() || !this.token,
      refusedLink: stored ? null : (registry.linkAside(this.id)?.role ?? null),
      newer: this.store.newer,
    };
    // Nothing else than this device has it, and it does not say what it has.
    if (!this.hasLink && this.store.isEmpty() && (!isRead || entry)) {
      this.setMeta({ unread: isRead ? 'empty' : 'unread' });
      return;
    }
    device.follow(!this.meta.shared);

    // Only a document we know (loaded from this device, with content) may decide what is orphaned.
    await this.media.init(this.mediaInUse(), isRead && !this.store.isEmpty());
    if (this.destroyed) return;
    this.media.onUploaded = (assetId) => {
      if (this.store.get().assets[assetId]) {
        this.store.commit([{ op: 'updateAsset', id: assetId, patch: { uploaded: true } }], {
          undoable: false,
        });
        this.notePartUnread(assetId, false);
        this.outgoing.look();
      }
    };
    this.media.onPartUnread = (assetId) => {
      const asset = this.store.get().assets[assetId];
      if (!asset || asset.uploaded) return;
      this.notePartUnread(assetId, true);
      this.unstored.add(asset, 'part');
    };
    this.media.onLocal = (assetId) => this.refreshMedia(assetId);
    this.media.onLost = (assetId) => {
      this.refreshMedia(assetId);
      this.scheduleMediaSync();
    };
    this.media.onMissing = (assetId) => this.serverLacks(assetId);
    this.media.onProxy = (assetId) => {
      if (this.meta.proxies) this.refreshMedia(assetId);
    };
    this.noteUploads();
    this.lostAssets.note();

    this.presence = { ...this.presence, role: this.meta.role };
    this.announce();

    this.followFrameRate();
    this.watchOverlaps();
    this.unsubs.push(
      this.store.subscribe(() => {
        this.noteNewer();
        this.pushProjectToPlayer();
        this.thumbs.follow(this.store.root());
        this.noteUploads();
        this.lostAssets.note();
        this.keepSelectionUnlocked();
        this.announceSequence();
        this.scheduleRegistry();
        this.scheduleMediaSync();
      }),
      // After the session's own: by the time a compound clip that went takes the person back to
      // the main timeline, the player has the view the store fell back to.
      followSequences(this),
      watchTaken(this),
      watchReplaced(this),
      this.media.subscribe(this.outgoing.look),
      this.peers.subscribe(this.takeColor),
      useUI.subscribe((s, prev) => {
        if (s.preview !== prev.preview) this.pushProjectToPlayer();
        if (s.selection !== prev.selection) {
          // Dropping a locked clip sets the selection again, and that round does the rest.
          if (this.keepSelectionUnlocked()) return;
          this.setPresence({ selection: s.selection });
        }
        if (s.workspace !== prev.workspace) this.setPresence({ page: s.workspace });
        if (s.following !== prev.following) this.joinFollowed(s.following);
      }),
    );

    // Published in another tab while this one was still opening it.
    if (this.followMove()) return;
    // Deleted from this device, and there only for as long as a tab has it open, or in the bin: this
    // one is to ask as that tab does, and not to put it back on the list by opening it.
    const isDeleted = deletions.has(this.id) || registry.binned(this.id) !== undefined;
    if (!entry && !this.hasLink && !this.store.isEmpty() && isDeleted) {
      this.offDevice = true;
      this.askWhetherToKeep();
    }
    this.opened = true;
    if (this.hasLink) {
      const attempt = this.connect(false);
      // Whether somebody's computer is on takes a while to find out. A copy that is here is opened
      // meanwhile, and what comes of it is shown as it comes.
      if (!isHosted() || this.store.isEmpty()) await attempt;
    } else {
      const look = this.lookAtPlace(false);
      if (!isHosted()) await look;
      if (this.destroyed) return;
      // Unknown project, no way to fetch it.
      if (!entry && this.store.isEmpty()) this.setMeta({ denied: true });
    }
    if (this.destroyed) return;
    // Opened with no network (or a server that was down): keep knocking.
    if ((this.token || this.linkToRetry()) && !this.meta.online && this.store.isEmpty())
      this.setMeta({ denied: true });
    // What this device has of it was slow to come.
    if (this.meta.denied && !this.refused && !this.store.isEmpty()) this.setMeta({ denied: false });
    this.scheduleReconnect();
    this.unsubs.push(ownServer.subscribe(() => void this.lookAtPlace()));
    const onNetwork = (): void => {
      this.reconnectDelay = 0;
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
      this.transfers.retryNow();
      if (this.hasLink) this.scheduleReconnect();
      else void this.lookAtPlace();
    };
    window.addEventListener('online', onNetwork);
    this.unsubs.push(() => window.removeEventListener('online', onNetwork));
    this.scheduleRegistry();
    this.scheduleMediaSync();
  }

  /**
   * A shared project that is not connected yet (opened offline, or the server was unreachable)
   * retries with a growing delay until it is, or until the server refuses the link outright.
   */
  private scheduleReconnect(): void {
    if (this.destroyed || this.reconnectTimer || this.providers.length || this.refused) return;
    if (!this.hasLink || !this.opened) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void (async () => {
        await this.connect(true);
        if (this.destroyed) return;
        this.reconnectDelay = Math.min(30_000, Math.max(2000, this.reconnectDelay * 1.6));
        this.scheduleReconnect();
      })();
    }, this.reconnectDelay);
  }

  /**
   * The link kept aside for this project, when this is a moment to ask the server about it again:
   * the person said so, another link to the project is being judged anyway, or nothing of the
   * project is on this device and asking is all there is left to do. With `server`, only a link that
   * is that server's: no other is shown it.
   */
  private linkToRetry(server?: Server): string | null {
    if (registry.get(this.id)?.token) return null;
    const aside = registry.linkAside(this.id);
    if (server?.explicit && aside?.serverId !== server.serverId) return null;
    return aside && (this.retrying || this.offered || this.store.isEmpty()) ? aside.token : null;
  }

  /** There is a link to ask the server about. */
  private get hasLink(): boolean {
    return !!(this.token || this.offered || this.linkToRetry());
  }

  /**
   * Make one attempt to reach the project's server. `force` asks the home server anew whether it is
   * there, where an answer from a moment ago would do otherwise.
   */
  private async connect(force: boolean): Promise<'accepted' | 'refused' | 'unreachable'> {
    if (this.providers.length) return 'accepted';
    // One attempt at a time: the network coming back must not start a second one beside it.
    if (this.connecting || this.destroyed || this.reloading) return 'unreachable';
    this.connecting = true;
    try {
      const server = await this.chooseServer(force);
      if (this.destroyed) return 'unreachable';
      const online = server !== null;
      if (online !== this.meta.online) this.setMeta({ online });
      if (!server) return 'unreachable';
      if (server.explicit) this.setMeta({ away: null });
      const access = await this.settleAccess(server);
      // The project may have been closed while the server was thinking.
      if (typeof access === 'string' || this.destroyed) return access === 'refused' ? access : 'unreachable';
      this.openRooms(server, access.token);
      return 'accepted';
    } finally {
      this.connecting = false;
      // What another tab wrote to the project list meanwhile.
      this.followList();
      // The link has come to nothing, and what is here is a project of this device as before.
      if (isHosted() && !this.hasLink) void this.lookAtPlace();
    }
  }

  // ─────────────────────────────────────────────────── whose server it is ──

  /** The server this project is on; `null` while the hosted editor has not reached one. */
  get server(): Server | null {
    return this.at;
  }

  /** Whose server that is, for a sentence about it. `null` for a project that is not shared. */
  get whereabouts(): ReturnType<typeof whereabouts> {
    const entry = registry.get(this.id);
    return entry ? whereabouts(entry) : null;
  }

  /**
   * What that server is called in a sentence. It is known from the project's link: the one that is
   * in use, the one that was refused, or the one this session was opened with. What is said when a
   * link is gone is about the server it led to all the same.
   */
  get serverName(): ServerName {
    return nameServer(this.seenAt);
  }

  /** Whose server the project is on by the link there is, or was: see `serverName`. `null`: there was none. */
  get seenAt(): Whereabouts | null {
    this.lastSeen = this.whereabouts ?? this.lostWhereabouts() ?? this.lastSeen;
    return this.lastSeen;
  }

  private lostWhereabouts(): Whereabouts | null {
    const aside = registry.linkAside(this.id);
    if (aside) return whereabouts(aside);
    if (!this.offered) return null;
    const { server, serverId } = this.named ?? {};
    return whereabouts({
      token: this.offered,
      server: server ?? undefined,
      serverId,
      by: this.by ?? undefined,
    });
  }

  /**
   * The server for this attempt, or `null` when there is none to go by for now. An editor with a
   * server of its own asks that one whether it is there. The hosted editor goes to the server the
   * project is on, and there may be more than one address for it: the one it had when this device
   * last reached it, the one of the person's own server if it is that, and the one a link names.
   * Each counts only once the server there has shown that it is the one. Until then nobody is told
   * a link.
   */
  private async chooseServer(force: boolean): Promise<Server | null> {
    const home = homeServer();
    if (home) {
      const place = await publishPlace(force);
      if (!this.destroyed) this.notePlace(place);
      return answers(place.state) ? home : null;
    }
    this.noteEntry();
    if (!canRecogniseServers()) {
      // The link is as good as before, and stays in the address: it is this page that will not do.
      this.refused = true;
      this.setMeta({ away: 'insecure', deniedBy: 'needs-https' });
      return null;
    }
    const entry = registry.get(this.id);
    const aside = registry.linkAside(this.id);
    let known = entry?.token ? serverOf(entry) : null;
    if (!entry?.token && aside && (!this.named || this.named.serverId === aside.serverId))
      known = serverOf(aside);
    if (this.offered && !this.named?.server && !known) {
      this.dropLink('incomplete-link', INCOMPLETE_LINK);
      return null;
    }
    if (known && this.named && this.named.serverId !== known.serverId) {
      this.judged();
      toast(OTHER_COMPUTER, 'error');
      if (this.store.isEmpty()) this.setMeta({ deniedBy: 'other-computer' });
    }
    const { named } = this;
    if (known) {
      if ((await known.identify()) === 'same') return known;
      let trouble = known.trouble;
      if (named?.server && named.server !== known.base && !this.destroyed) {
        const moved = serverAt(named.server, named.serverId);
        if ((await moved.identify()) === 'same') {
          // The same server at another address, and it has shown that it is. Everything else that
          // is on it is there as well.
          registry.moveServer(named.serverId, named.server);
          ownServer.moved(named.serverId, named.server);
          this.noteEntry();
          return moved;
        }
        trouble = moved.trouble;
      }
      if (!this.destroyed) this.setMeta({ away: trouble });
      return null;
    }
    if (!named) return null;
    // A link to what is on the person's own computer is good there, whatever address it names: that
    // may be the one of another day, and leads over the internet and back at best.
    const own = ownServer.get();
    const mine = own?.serverId === named.serverId ? serverOfOwn(own) : null;
    let server = mine;
    if (!server || (await server.identify()) !== 'same') {
      server = named.server && !this.destroyed ? serverAt(named.server, named.serverId) : null;
      if (!server || (await server.identify()) !== 'same') {
        const trouble = (mine ?? server)?.trouble;
        if (trouble && !this.destroyed) this.setMeta({ away: trouble });
        return null;
      }
    }
    if (this.destroyed) return null;
    return this.store.isEmpty() || (await this.mayJoin()) ? server : null;
  }

  /**
   * This device has the project as one of its own, and a link says that it is on somebody's server.
   * Merging the two cannot be taken back, so the person is asked first. Without their yes
   * nothing is sent, and the link is done with.
   */
  private async mayJoin(): Promise<boolean> {
    if (this.joining) return true;
    const yes = await confirm({
      title: `Join “${this.store.root().settings.name}”?`,
      message:
        'What is there now is merged with your copy. A copy of yours as it is now stays on this device.',
      confirmLabel: 'Join',
      signal: this.closing.signal,
    });
    // An answer that comes after the project was closed is about nothing.
    if (this.destroyed) return false;
    this.joining = yes;
    if (!yes) this.judged();
    return yes;
  }

  /**
   * Keep this copy as it is before it is joined to what is on a server: as a project of its own, with
   * all of its media that is here. Returns whether it is there, whole.
   */
  private async keepCopy(): Promise<boolean> {
    let copyId: string | null = null;
    try {
      // What is only in memory is on its way to the device; what could not be stored has no copy.
      await this.media.savesSettled();
      const copy = copyOfProject(this.store.root(), (name) => `${name} (before joining)`);
      const here = Object.keys(copy.assets).filter((id) => this.media.get(id).local);
      if (here.some((id) => this.media.get(id).unsaved)) return false;
      copyId = await createProject(copy.settings, copy, true);
      // A list that has no room left says only that it is not kept.
      if (!registry.saved()) throw new Error('the copy was not stored');
      await mergeStored(copyId, 'review', this.reviewDoc);
      await copyAllProjectMedia(this.id, copyId, here);
      const { thumb, duration } = registry.get(this.id) ?? {};
      registry.upsert({ id: copyId, ...(thumb && { thumb }), ...(duration && { duration }) });
      if (!this.destroyed) return true;
    } catch (err) {
      console.warn('[session] no copy could be kept before joining', err);
    }
    if (copyId) await deleteLocalProject(copyId);
    return false;
  }

  /** The link has been judged, whatever came of it: it need not be held on to any longer. */
  private judged(): void {
    if (!this.linkPending) return;
    this.offered = null;
    this.named = null;
    this.onLinkJudged();
  }

  /** The link cannot be followed at all, and there is no other way to the project's server. */
  private dropLink(why: DeniedBy, text: string): void {
    this.judged();
    this.token = null;
    if (this.store.isEmpty()) {
      this.refused = true;
      this.setMeta({ shared: false, denied: true, deniedBy: why });
    } else toast(text, 'error');
  }

  private noteEntry(): void {
    const { token, server, serverId } = registry.get(this.id) ?? {};
    this.runsOn = token ? `${token} ${server} ${serverId}` : '';
  }

  /**
   * Another tab has reached the project's server at another address, or has a better link to it:
   * this one goes there too. Its own changes to the list are made while it connects.
   */
  private followServer(entry: ProjectEntry | undefined): void {
    if (!isHosted() || this.connecting || !entry?.token) return;
    const before = this.runsOn;
    this.noteEntry();
    if (this.runsOn === before) return;
    this.media.cancelTransfers();
    if (this.providers.length) this.closeRooms();
    // The link belongs to the server it came with, and nobody else is to be asked with it.
    this.at = null;
    this.token = entry.token;
    this.refused = false;
    this.setMeta({ shared: true, refusedLink: null });
    this.knock();
  }

  /** Follow a server that has to show who it is: what is on it can be had only while contact holds. */
  private followContact(server: Server): void {
    this.stopFollowingServer();
    this.at = server;
    if (!server.explicit) return;
    this.stopFollowingServer = server.subscribe(() => {
      if (this.destroyed || !this.providers.length) return;
      if (server.sure) {
        this.setMeta({ away: null });
        if (this.meta.contact) return;
        this.regainedAt = performance.now();
        this.connectMedia(server);
        return;
      }
      if (server.trouble) this.setMeta({ away: server.trouble });
      if (this.meta.contact) this.disconnectMedia();
      void this.checkContact(server);
    });
  }

  /**
   * A request failed while a connection is open. Its room will not ask who is there before it
   * closes, so that is done here, until the server has answered or the room is gone. When the same
   * goes wrong again and again (an error page in front of the server, for one file) it is asked at
   * growing intervals: with every answer all that is on the server is asked for anew.
   */
  private async checkContact(server: Server): Promise<void> {
    if (this.checking === server) return;
    this.checking = server;
    const again = performance.now() - this.regainedAt < STEADY_MS;
    this.leftAlone = again ? Math.min(15_000, Math.max(CHECK_AGAIN_MS, this.leftAlone * 2)) : 0;
    if (again) await new Promise((r) => setTimeout(r, this.leftAlone));
    // The project may be on the server at another address by the time this one has answered.
    const wanted = (): boolean =>
      this.checking === server && this.at === server && this.openRoom.size > 0 && !server.sure;
    for (let wait = CHECK_AGAIN_MS; wanted(); wait = Math.min(15_000, wait * 2)) {
      if ((await server.identify()) !== 'same') await new Promise((r) => setTimeout(r, wait));
    }
    if (this.checking === server) this.checking = null;
  }

  /** From now on the engine and the transfers get what they need from the server. */
  private connectMedia(server: Server): void {
    if (!this.token) return;
    const canWrite = canEdit(this.meta.role);
    this.media.setRemote({ projectId: this.id, token: this.token, canWrite, server });
    if (!this.meta.contact) this.setMeta({ contact: true });
    this.refreshFar();
    // What was stopped goes on when its turn comes, and what failed waits for longer each time. All
    // of it is tried at once only when a room has been opened again (`onRoomSynced`).
    this.scheduleMediaSync();
  }

  /** From now on they do not: what was under way is stopped, and no address with a link in it is left. */
  private disconnectMedia(): void {
    this.media.setRemote(null);
    this.media.cancelTransfers();
    this.setMeta({ contact: false });
    this.refreshFar();
  }

  /** Have the engine ask again for everything that is on the server and not here. */
  private refreshFar(): void {
    for (const a of Object.values(this.store.get().assets)) {
      if (a.uploaded && !this.media.get(a.id).local) this.refreshMedia(a.id);
    }
  }

  /** Keep what was found out about the place this project would be published to. */
  private notePlace(place: PublishPlace): void {
    const { state, publicUrl } = place;
    if (state !== this.meta.place || publicUrl !== this.meta.publicUrl)
      this.setMeta({ place: state, publicUrl });
  }

  /**
   * Look whether a project that is not shared could be published from here now. What is found goes
   * into `meta.place` and `meta.online`. A shared project has its own server to go by.
   */
  lookAtPlace(force = true): Promise<void> {
    if (this.destroyed || this.meta.shared) return Promise.resolve();
    this.looking ??= this.lookNow(force).finally(() => (this.looking = null));
    return this.looking;
  }

  private async lookNow(force: boolean): Promise<void> {
    const place = await publishPlace(force);
    if (this.destroyed || this.meta.shared) return;
    this.notePlace(place);
    const online = answers(place.state);
    if (online !== this.meta.online) this.setMeta({ online });
  }

  /** Try the project's server now instead of when its turn comes. */
  private knock(): void {
    if (this.providers.length) {
      for (const p of this.providers) p.tryNow();
      return;
    }
    this.reconnectDelay = 0;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.scheduleReconnect();
  }

  /**
   * Somebody is looking at a screen that waits for the server: look for it every few seconds, until
   * the function that comes back is called. Nothing is asked from a tab that is not on show, nor
   * where the browser would put a question to the person.
   */
  waitForServer(): () => void {
    const look = (): void => {
      if (document.hidden) return;
      if (!this.meta.shared) void this.lookAtPlace();
      else if (this.meta.status !== 'connected') this.knock();
    };
    look();
    const timer = setInterval(look, LOOK_FOR_SERVER_MS);
    const stop = (): void => clearInterval(timer);
    this.unsubs.push(stop);
    return stop;
  }

  // ───────────────────────────────────────────────────────────── the link ──

  /** Ask the server about this project with a token: what the token allows, and how the project stands. */
  private async inquire(
    token: string,
    server: Server,
  ): Promise<ProjectInfo | 'refused' | 'unreachable' | Deleted> {
    try {
      const signal = AbortSignal.any([this.closing.signal, AbortSignal.timeout(ACCESS_TIMEOUT_MS)]);
      this.answer = await server.projectInfo(this.id, token, signal);
      return this.answer;
    } catch (err) {
      // Said only to a link that was good while there was a project, and never taken back.
      if (isDeleted(err)) return 'deleted';
      // Only a real refusal is final; a network failure or a busy server is asked again later. And
      // only the server itself can refuse: whatever stands in front of it knows nothing of links.
      if (err instanceof ApiError && err.answered && isRefusal(err.status)) return 'refused';
      if (!this.destroyed) console.warn('[session] project not reachable on server', err);
      return 'unreachable';
    }
  }

  /** Ask the server what a token allows on this project. */
  private async ask(token: string, server: Server): Promise<Verdict | Deleted> {
    const info = await this.inquire(token, server);
    return typeof info === 'string' ? info : { token, role: info.role };
  }

  /**
   * Have the server judge the stored token and the one the link offered, and settle on the better.
   * Only a token it accepted is ever stored, so a mistyped or lesser link cannot replace the access
   * this device already has, and a refused link leaves no trace in the project list. Both are asked
   * about at the one server that was chosen for the attempt.
   */
  private async settleAccess(
    server: Server,
  ): Promise<{ token: string; role: Role } | 'refused' | 'unreachable'> {
    // A link kept aside is asked about in the stored one's place. Offered again as a link, it is
    // judged as one, so that its answer is said the way any link's is.
    const aside = this.linkToRetry(server);
    const entry = registry.get(this.id);
    const here = entry?.token && (!server.explicit || entry.serverId === server.serverId);
    const stored = (here ? entry.token : null) ?? (aside === this.offered ? null : aside);
    const [kept, link] = await Promise.all([
      stored ? this.ask(stored, server) : null,
      this.offered ? this.ask(this.offered, server) : null,
    ]);
    if (this.destroyed) return 'unreachable';
    // Another tab has stored a link to this project meanwhile, and it may be the better one: the two
    // are judged side by side. On another server than this one, that is for the next attempt.
    const now = registry.get(this.id);
    if (now?.token && now.token !== entry?.token)
      return !server.explicit || now.serverId === server.serverId ? this.settleAccess(server) : 'unreachable';
    if (kept === 'deleted' || link === 'deleted') {
      // Both links are to this one project, so what either was told holds for the other. Only a
      // genuine link is told, so what it says about its role is true.
      const told = [kept === 'deleted' ? stored : null, link === 'deleted' ? this.offered : null];
      this.judged();
      this.joining = false;
      this.projectDeleted(told.some((token) => !!token && claimedRole(token) === 'owner'));
      return 'refused';
    }
    if (kept === 'unreachable' || link === 'unreachable') {
      // Nothing local to show either; a later attempt clears this.
      if (this.store.isEmpty()) this.setMeta({ denied: true });
      return 'unreachable';
    }
    const { granted, offered } = chooseAccess(kept, link);
    const asideBy = registry.linkAside(this.id)?.by;
    // One that is about to be joined stays in the address until it is kept on this device.
    if (!this.joining || !granted) this.judged();
    if (offered === 'refused' && (granted || !this.store.isEmpty())) {
      toast(
        granted
          ? 'That link is not valid for this project. You still have the access you had before.'
          : 'That link is not valid for this project.',
        'error',
      );
    } else if (offered === 'surplus' && granted && link && link !== 'refused' && link.role !== granted.role) {
      toast(
        `You already have ${ACCESS_NAME[granted.role]} access to this project, so the ${ACCESS_NAME[link.role]} link changes nothing.`,
      );
    }
    if (!granted) {
      this.joining = false;
      this.loseAccess(kept);
      return 'refused';
    }
    // Only now is it certain that there is something to join, and this copy is still as it was.
    if (this.joining) {
      const whole = await this.keepCopy();
      this.joining = false;
      if (this.destroyed) return 'unreachable';
      if (!whole) {
        this.judged();
        toast(NO_ROOM_TO_JOIN, 'error');
        return 'refused';
      }
    }
    this.token = granted.token;
    this.refused = false;
    const by = offered === 'adopted' ? this.by : granted.token === aside ? asideBy : entry?.by;
    registry.upsert({
      id: this.id,
      token: granted.token,
      role: granted.role,
      by: by ?? undefined,
      ...(server.explicit && { server: server.base, serverId: server.serverId! }),
    });
    this.judged();
    this.noteEntry();
    this.followContact(server);
    // The server takes the link it refused before: it is in use again, or one that allows more is.
    // The copy kept aside is looked up afresh, not taken from what this round offered: it is also
    // still there from a visit that had the link accepted but could not save the list.
    const waiting = registry.linkAside(this.id)?.token;
    if (waiting && [kept, link].some((v) => v && v !== 'refused' && v.token === waiting)) {
      registry.releaseLinkAside(this.id);
    }
    this.setMeta({ shared: true, denied: false, deniedBy: null, refusedLink: null });
    this.applyRole(granted.role);
    if (server.explicit) this.lookAtAddress(server);
    return granted;
  }

  /**
   * The server will not have any token we hold: stop asking, and say what that means here. What is
   * on this device is from now on a copy of its own, and whoever holds it may work on it. `stored`
   * is the server's answer about the token the project list holds, if it holds one.
   */
  private loseAccess(stored: Verdict | null): void {
    // Looked up while there is still a link to go by.
    const server = atStart(this.serverName.full);
    this.refused = true;
    this.token = null;
    const entry = registry.get(this.id);
    // Kept in the list, the link would be offered to the server again on every later visit, to end
    // in this same message. So it leaves the list, but not the device: it is put aside first, and
    // where that fails the entry stays as it is.
    let fate = entry?.token
      ? entryFate(
          stored,
          { loaded: this.device?.isRead === true, empty: this.store.isEmpty() },
          (entry.role ?? claimedRole(entry.token)) === 'owner',
        )
      : 'keep';
    if (fate !== 'keep' && !registry.setLinkAside(this.id)) fate = 'keep';
    const aside = registry.linkAside(this.id);
    if (this.store.isEmpty()) {
      // With nothing here to open either, the whole entry goes.
      if (fate === 'forget') this.unlist();
      this.setMeta({ denied: true, unlisted: fate === 'forget' });
    } else if (this.meta.shared) {
      this.setMeta({ shared: false, refusedLink: aside?.role ?? null });
      this.applyRole('owner');
      toast(
        `${server} no longer accepts your link to this project.` +
          (this.offDevice ? '' : yourCopy(this.meta, 'does not sync')) +
          (aside ? ' The link is kept, and you can try it again under Share.' : ''),
        'error',
      );
      if (this.offDevice) this.askWhetherToKeep();
      if (isHosted()) void this.lookAtPlace();
    }
  }

  /**
   * Ask what address the project's server gives to others now, for `meta.publicUrl`. It can be
   * another one after every start.
   */
  lookAtAddress(server = this.server): void {
    void server?.health(true).then((health) => this.server === server && this.noteAddress(health?.publicUrl));
  }

  private noteAddress(publicUrl: string | null | undefined): void {
    if (this.destroyed || publicUrl === undefined || publicUrl === this.meta.publicUrl) return;
    this.setMeta({ publicUrl });
  }

  /**
   * The project was deleted from the server by its owner. The server says so only to a link that
   * was good while there was a project: on a connection it closes for it, or when it is asked.
   * Unlike a refusal this is for good, so no link is kept to ask again with. What this device
   * holds of the project stays, as a local project that is no longer shared, and its card says
   * why. With nothing of it here there is nothing to keep, and it leaves the project list.
   *
   * `own` says that the link the server answered is the owner's. Then, or when the link this
   * device keeps for the project is, the project was deleted by whoever is at this device: here
   * or on another one. Done here, in another tab, that tab was told what is to become of this
   * device's copy and carries it out a moment after this session hears of the deletion. It
   * takes the link off the project's entry, or it deletes the project from this device as well
   * (`followList` hears of that). So the owner's device is not promised a copy that may be on its
   * way out, and the card of one that stays has nothing to explain. Nor is the entry written
   * here, where the list may still be known as it was before that tab wrote it: that is left to
   * this session's next look at the list (`flushRegistry`), a moment from now.
   */
  private projectDeleted(own: boolean): void {
    if (this.destroyed) return;
    const entry = registry.get(this.id);
    const owners = own || (entry !== undefined && ownsProject(entry));
    const said = deletedFrom(this.serverName);
    this.refused = true;
    this.deleted = { notice: !owners };
    this.token = null;
    this.offered = null;
    this.named = null;
    registry.dropLinkAside(this.id);
    // Transfers that were under way have nowhere to go, and nothing asks for them again.
    this.transfers.want([]);
    this.media.cancelTransfers();
    if (this.offDevice) {
      this.nothingMore();
      toast(said, 'error');
      return;
    }
    if (this.isUnread) {
      // It stays on the list for when the browser hands over what is stored here of it.
      registry.unlink(this.id, owners ? {} : { deletedByOwner: true });
      this.setMeta({ shared: false, refusedLink: null, denied: false, unread: 'unread', deleted: true });
      toast(said, 'error');
      return;
    }
    if (this.store.isEmpty()) {
      if (entry) this.unlist();
      this.setMeta({
        shared: false,
        refusedLink: null,
        denied: true,
        unlisted: entry !== undefined,
        deleted: true,
      });
      toast(said, 'error');
      return;
    }
    // A look at the list that was already due would come too soon.
    if (this.registryTimer) clearTimeout(this.registryTimer);
    this.registryTimer = null;
    this.scheduleRegistry();
    this.setMeta({ shared: false, refusedLink: null, deleted: true });
    if (isHosted()) void this.lookAtPlace();
    this.applyRole('owner');
    toast(owners ? said : said + yourCopy(this.meta, 'is no longer shared'), 'error');
  }

  /** A room was closed because the project was deleted. Its other room hears the same. */
  private onProjectDeleted(): void {
    if (this.destroyed || !this.providers.length) return;
    this.closeRooms();
    this.projectDeleted(this.meta.role === 'owner');
  }

  /** Take this project off the project list. That is this session's doing, and no news to it. */
  private unlist(): void {
    this.listed = false;
    registry.remove(this.id);
  }

  /**
   * Keep up with the project list, which other tabs write as well. An entry that goes while this
   * session has the project open is another tab deleting the project from this device, and is
   * remembered as that. A project that its owner deleted from the server has nothing left
   * anywhere by then, which is shown at once (`nothingMore`).
   */
  private followList(): void {
    const entry = registry.get(this.id);
    const taken = this.listed && !entry;
    this.listed = entry !== undefined;
    if (this.destroyed || this.followMove()) return;
    if (!taken) {
      // Kept in another tab that had it open, it is kept in this one as well.
      if (entry && this.meta.offDevice) this.keepOnDevice();
      this.followServer(entry);
      return;
    }
    this.offDevice = true;
    if (this.deleted) this.nothingMore();
    else if (this.meta.shared) this.leaveDeviceOnceUploaded();
    else this.askWhetherToKeep();
  }

  /**
   * The project was published in another tab, and goes on under the id its server gave it. What
   * is under the old one is on its way out, and what is changed there nobody would ever see. So
   * this session stops writing to the project list, sees to it that whatever this tab alone has gets
   * to the new place, and has the editor go there. Returns whether the project has gone.
   */
  private followMove(): boolean {
    if (this.moved) return true;
    const to = moves.to(this.id);
    // A note about a project that is not on the list leads nowhere: the list could not be saved, or
    // the project was deleted since.
    if (!to || !registry.get(to)) return false;
    this.moved = to;
    this.setMeta({ movedTo: to });
    this.carrying = (async () => {
      await this.finishTake();
      await this.importsSettled();
      // Of what the other tab took along nothing changes.
      await this.carryDocs(to);
      await moveProjectMedia(this.id, to);
      // And once more, for what was still under way in this tab when it heard of the move.
      await this.carryDocs(to);
    })()
      .catch((err: unknown) => console.warn('[session] not everything could follow the project', err))
      .then(() => {
        this.carried = true;
        if (!this.destroyed) this.onMoved(to);
      });
    return true;
  }

  /**
   * Merge both documents, as this session has them, into what is stored under another id. When this
   * device cannot store that, the session that opens the project there gets it from this page's
   * memory, and has the server to give it to. Drafts go along, and what was said of an import.
   */
  private async carryDocs(to: string): Promise<void> {
    moveDrafts(this.id, to);
    importReports.move(this.id, to);
    try {
      await mergeStored(to, 'project', this.doc);
      await mergeStored(to, 'review', this.reviewDoc);
      alongInMemory.delete(to);
    } catch (err) {
      console.warn('[session] what could not be stored goes along in memory', err);
      alongInMemory.set(to, {
        project: Y.encodeStateAsUpdate(this.doc),
        review: Y.encodeStateAsUpdate(this.reviewDoc),
      });
    }
  }

  /** Take in what the session before this one could not store: see `carryDocs`. */
  private takeUp(): void {
    const along = alongInMemory.get(this.id);
    if (!along) return;
    alongInMemory.delete(this.id);
    Y.applyUpdate(this.doc, along.project);
    Y.applyUpdate(this.reviewDoc, along.review);
  }

  /** The project is on the list, and what this device has of it was not handed over: nothing is here. */
  get isUnread(): boolean {
    return this.listed && this.store.isEmpty() && this.device?.isRead === false;
  }

  /** The id to go to, once everything this tab had of the project is there: see `onMoved`. */
  get movedTo(): string | null {
    return this.carried ? this.moved : null;
  }

  /**
   * The project is gone from the server and from this device. Where something was done here that never
   * got to the server, this tab alone has that, and the person says what is to become of it.
   */
  private nothingMore(): void {
    if (this.owing === 'nothing' || this.store.isEmpty()) {
      this.nothingLeft();
      return;
    }
    this.setMeta({ shared: false, refusedLink: null, deleted: true });
    this.applyRole('owner');
    this.askWhetherToKeep();
  }

  /**
   * The project is gone from the server and from this device. The databases this session wrote
   * to are being deleted, so it stops writing to them, and it shows what opening the project
   * afresh would: that it is not available. The project list is left as the other tab made it.
   */
  private nothingLeft(): void {
    this.leaveDevice();
    this.hush();
    this.setMeta({
      shared: false,
      refusedLink: null,
      leftDevice: false,
      denied: true,
      unlisted: true,
      deleted: true,
    });
  }

  // ─────────────────────────────────────────────────────── on this device ──

  /** Have the documents stored on this device, and follow what becomes of that. */
  private openDevice(): DeviceCopy {
    const device = new DeviceCopy(this.id, { project: this.doc, review: this.reviewDoc });
    this.device = device;
    const noteKept = (): void => {
      const { kept, noRoom } = device.state;
      if (kept !== this.meta.kept || noRoom !== this.meta.noRoom) this.setMeta({ kept, noRoom });
    };
    device.onChange = () => {
      if (this.destroyed || this.device !== device) return;
      // What this device has stored came after all: now there is something to open.
      const { unread, denied } = this.meta;
      if (device.isRead && (unread === 'unread' || (denied && !this.store.isEmpty()))) this.onReload();
      noteKept();
    };
    noteKept();
    device.onMediaNews = (news, from) => {
      if (!this.meta.shared) this.media.hear(news, from);
    };
    this.media.onNews = (news) => device.tabs.say(news);
    return device;
  }

  /** The media that something in the project refers to: its list of files, and every clip there is. */
  private mediaInUse(): string[] {
    const p = this.store.root();
    const clips = [...everyClip(p), ...this.store.hiddenClips()];
    return Array.from(new Set([...Object.keys(p.assets), ...assetsUsedBy(clips)]));
  }

  /**
   * Another tab deleted this project from this device, and there is no other copy of it: all of
   * it is in this tab. It is not edited any more, but it is still whole, and its files stay where
   * they are for as long as this tab holds on to them.
   */
  private askWhetherToKeep(): void {
    const taken = this.finishTake();
    void (this.isBinned ? this.finishInBin(taken) : this.device?.rest());
    this.hush();
    this.setMeta({ offDevice: true, leftDevice: false });
  }

  /** The project is in the bin: it was deleted, and everything of it stays on this device for a while. */
  private get isBinned(): boolean {
    return this.offDevice && registry.binned(this.id) !== undefined;
  }

  /**
   * What this tab has of a project that is in the bin now, and is not stored yet, is to be there when
   * it is brought back. Where the device does not take it, that is tried for as long as this tab is there.
   */
  private async finishInBin(taken: Promise<void> | null): Promise<void> {
    const { device } = this;
    await taken;
    await this.importsSettled();
    if (await device?.finish()) await device?.rest();
  }

  /**
   * The person keeps a project that another tab deleted from this device: it is stored again as it
   * is here, and goes back on the project list.
   */
  keepOnDevice(): void {
    if (!this.meta.offDevice) return;
    this.offDevice = false;
    this.setMeta({ offDevice: false });
    // On the list first: whoever is waiting to delete its files leaves them alone then.
    this.listed = true;
    registry.takeOutOfBin(this.id);
    this.flushRegistry();
    if (this.hasLetGo) this.letGo = holdOpen(this.id);
    this.hasLetGo = false;
    this.device?.leave();
    void this.device?.rest();
    this.openDevice();
    this.media.returnToDevice();
    this.followTabs(true);
  }

  /** From now on nothing of the project is written to this device, and whoever deletes it there may. */
  private leaveDevice(): void {
    this.hasLetGo = true;
    const { letGo } = this;
    void Promise.all([this.device?.rest(), this.media.stopProxies()]).then(() => letGo());
  }

  /**
   * Another tab deleted a shared project from this device. It goes on here from the server, once
   * that has the files which only this device has.
   */
  private leaveDeviceOnceUploaded(): void {
    void this.device?.rest();
    if (!this.meta.leftDevice) this.setMeta({ leftDevice: true });
    // What was stored here is not any more.
    if (this.owing === 'stored') this.owing = 'done';
    this.noteBehind();
    const assets = Object.values(this.store.root().assets);
    if (this.canEdit && assets.some((a) => !a.uploaded && this.media.get(a.id).local)) return;
    this.media.leaveDevice();
    this.leaveDevice();
  }

  /**
   * Keep in step with the other tabs that have the project open, by what they store on this device.
   * A shared project does not: its server keeps everybody in step, and its files are there.
   */
  private followTabs(on: boolean): void {
    this.device?.follow(on);
    if (!on || this.offDevice) return;
    this.device?.tabs.say({ what: 'hello' });
    void this.media.init(this.mediaInUse());
  }

  /** The server has said that it has everything that was done here, for everyone in the project to have. */
  private get isConfirmed(): boolean {
    const { shared, notSaving, unwritten } = this.meta;
    return shared && notSaving === null && !unwritten && this.owing === 'nothing';
  }

  /** What was done here and is not on this device yet, or could not be stored: see `guardLeaving`. */
  private unsavedHere(): Stake | null {
    // Not even open yet, with a database that does not answer: nobody has done anything.
    if (!this.opened && this.store.isEmpty()) return null;
    if (isRefusedHere(this.meta) && !this.isConfirmed) return 'unsaved';
    // It is on its way to the id the project has now.
    if (this.meta.movedTo !== null && !this.carried) return 'saving';
    return this.meta.kept === 'saving' && !this.isConfirmed ? 'saving' : null;
  }

  /** Others wait for a file that only this device has, and it is on its way to them. */
  private uploading(): Stake | null {
    if (!this.media.connected || !this.canEdit) return null;
    const isOnItsWay = (a: Asset): boolean => {
      const { local, transferError } = this.media.get(a.id);
      return local && !a.uploaded && transferError === null;
    };
    return Object.values(this.store.root().assets).some(isOnItsWay) ? 'upload' : null;
  }

  /**
   * Offer the link the server refused once more, because the person asked. Accepted, the project
   * is shared again and this copy joins what the others have.
   */
  async retryLink(): Promise<'accepted' | 'refused' | 'unreachable'> {
    if (this.destroyed || this.retrying) return 'unreachable';
    this.retrying = true;
    try {
      return await this.connect(true);
    } finally {
      this.retrying = false;
    }
  }

  /** Let go of the link the server refused. This copy is a project of its own from now on. */
  forgetLink(): void {
    registry.dropLinkAside(this.id);
    this.setMeta({ refusedLink: null });
  }

  private applyRole(role: Role): void {
    if (role !== this.meta.role) this.setMeta({ role });
    if (role !== this.presence.role) {
      this.presence = { ...this.presence, role };
      this.announce();
    }
    if (!this.token) return;
    if (!this.offDevice && registry.get(this.id)?.role !== role) registry.upsert({ id: this.id, role });
    if (this.media.connected && this.at) {
      const canWrite = canEdit(role);
      this.media.setRemote({ projectId: this.id, token: this.token, canWrite, server: this.at });
    }
  }

  private openRooms(server: Server, token: string): void {
    this.media.setRemote({ projectId: this.id, token, canWrite: canEdit(this.meta.role), server });
    if (!this.meta.contact) this.setMeta({ contact: true });
    // Both rooms can refuse, displace and turn away a connection, each for reasons of its own.
    const room = (kind: DocKind, doc: Y.Doc, awareness?: Awareness): SyncProvider =>
      new SyncProvider(server.room(this.id, kind, token), doc, {
        awareness,
        onStatus: (status) => {
          this.noteRoom(server, kind, status);
          this.onRoomStatus(kind, status);
        },
        onSynced: () => this.onRoomSynced(kind),
        onSettled: () => this.noteSettled(),
        onControl: (msg) => this.onControl(kind, msg),
        onRefused: () => void this.whyRefused(kind),
        onDisplaced: () => this.waitFor(kind, DISPLACED),
        onTurnedAway: (said) => this.onTurnedAway(kind, said),
        onTaken: () => this.setNotSaving(kind, null),
        onPresenceIgnored: (reason) => this.onPresenceIgnored(reason),
        onDeleted: () => this.onProjectDeleted(),
        onOutdated: () => this.onOutdated(kind),
      });
    this.providers = [room('project', this.doc, this.awareness), room('review', this.reviewDoc)];
    // The answer that settled the link also says how the documents stand. One the server holds
    // more of than it loads is shut before the first knock, and is said to be now: not after a few
    // failed attempts, during which an empty editor would stand where the project should be.
    const { answer } = this;
    for (const kind of ['project', 'review'] as const) {
      if (answer && availabilityOf(answer, kind) === 'too-large') this.judgeRefusal(kind, answer);
    }
    // Until now the engine was told that media on the server is out of reach, and it remembers.
    this.refreshFar();
    this.scheduleMediaSync();
  }

  /** A room's connection opened, closed or never came about. While one is open, contact holds. */
  private noteRoom(server: Server, kind: DocKind, status: SyncStatus): void {
    const open = status === 'connected';
    if (open === this.openRoom.has(kind)) {
      if (status === 'offline') server.roomFailed();
    } else if (open) {
      this.openRoom.add(kind);
      server.roomOpened();
    } else {
      this.openRoom.delete(kind);
      server.roomClosed();
    }
  }

  /** What the server is known to have of what was done here has changed, in one of the rooms. */
  private noteSettled(): void {
    const settled = !!this.providers.length && this.providers.every((p) => p.settled);
    if (settled) this.owing = 'nothing';
    this.noteBehind();
    this.settled.set(settled);
  }

  /**
   * Keep in `meta` whether the server is without something that this tab alone may have. Nothing
   * is, however long the server takes to answer, where only this device has more than it, and where
   * nobody has done anything: as a project is opened that is true of every one.
   */
  private noteBehind(): void {
    const rooms = this.providers;
    const behind = this.owing === 'done' && (!rooms.length || rooms.some((p) => p.behind));
    if (behind !== this.meta.behind) this.setMeta({ behind });
  }

  private closeRooms(): void {
    const rooms = this.providers;
    this.providers = [];
    for (const p of rooms) p.destroy();
    this.noteSettled();
    this.media.setRemote(null);
    if (isHosted()) this.setMeta({ contact: false });
    this.turnedDown.clear();
    this.waiting.clear();
    this.unsaved.project = this.unsaved.review = null;
    this.unwritten.clear();
    this.setMeta({ status: 'offline', synced: false, busy: false, notSaving: null, unwritten: false });
  }

  private provider(kind: DocKind): SyncProvider | undefined {
    return this.providers[kind === 'project' ? 0 : 1];
  }

  private onRoomStatus(kind: DocKind, status: SyncStatus): void {
    const connected = status === 'connected';
    if (connected) {
      this.turnedDown.delete(kind);
      this.waiting.delete(kind);
    } else this.setStored(kind, true); // it says so again in its first words
    // What the session shows as its connection is that of the project; comments ride along.
    if (kind !== 'project') return;
    if (connected) this.store.connectedAnew();
    // An open socket settles what the failed attempts before it left in doubt.
    const settled = connected
      ? { online: true, away: null, busy: false, denied: false, deniedBy: null }
      : null;
    // A server that is back can have another address by then, and says so when it is asked anew.
    const lost = !connected && this.meta.status === 'connected' ? { publicUrl: null } : null;
    this.setMeta({ status, synced: connected ? this.meta.synced : false, ...settled, ...lost });
  }

  private onRoomSynced(kind: DocKind): void {
    if (kind !== 'project') return;
    this.setMeta({ synced: true });
    this.transfers.retryNow();
    this.scheduleMediaSync();
    // What was placed here while the connection was down may lie on what others placed meanwhile.
    this.scheduleOverlaps();
  }

  private onControl(kind: DocKind, msg: ControlMessage): void {
    if (isRole(msg.role) && msg.role !== this.meta.role) this.applyRole(msg.role);
    if (msg.type === 'stored') {
      const ok = msg.ok !== false;
      const over = ok && this.unwritten.has(kind);
      this.setStored(kind, ok);
      if (over && !this.meta.unwritten)
        toast(
          `${atStart(this.serverName.full)} saves this project again.`,
          'success',
          undefined,
          undefined,
          'stored',
        );
    }
    if (msg.type !== 'readonly') return;
    // It costs this device its copy, so it is taken from a server only about a document that this
    // role may not write. No server in its right mind says it of another.
    if (!canWriteDoc(this.meta.role, kind)) void this.discardLocalCopy(kind);
    else console.warn(`[session] the server calls the ${kind} document read-only for this role`);
  }

  /**
   * A room has no place for this client right now, and its connection keeps trying. That is said
   * with `text` when the waiting begins, not at every attempt. The other room usually follows
   * within the moment, for the same reason, and is not worth a second notice.
   */
  private waitFor(kind: DocKind, text: string | null): void {
    const began = !this.waiting.has(kind);
    this.waiting.add(kind);
    if (kind === 'project' && !this.meta.busy) this.setMeta({ busy: true, denied: false });
    const now = performance.now();
    if (!began || !text || now - this.waitingSaidAt < WAITING_TOGETHER_MS) return;
    this.waitingSaidAt = now;
    toast(text);
  }

  /**
   * Record why a document is not reaching the server (`null`: it is again), and say so once. The
   * connection tries again every minute, and would say the same thing each time.
   */
  private setNotSaving(kind: DocKind, why: string | null): void {
    this.unsaved[kind] = why;
    const notSaving = this.unsaved.project ?? this.unsaved.review;
    if (notSaving !== this.meta.notSaving) this.setMeta({ notSaving });
    if (!why || this.told.has(why)) return;
    this.told.add(why);
    toast(why, 'error');
  }

  /** Note whether the server can write a document to its disk. That it cannot is said when it begins. */
  private setStored(kind: DocKind, ok: boolean): void {
    if (ok) this.unwritten.delete(kind);
    else this.unwritten.add(kind);
    const unwritten = this.unwritten.size > 0;
    const began = unwritten && !this.meta.unwritten;
    if (unwritten !== this.meta.unwritten) this.setMeta({ unwritten });
    if (began) toast(unwrittenNotice(this.serverName), 'error', undefined, undefined, 'stored');
  }

  /**
   * The server ended a connection over what this client sent: the document is full, the server
   * has no memory for more, or one message was more than it reads. Where this client may write
   * the document, its changes stay on the device and are offered again now and then. Where it may
   * not, they are changes the server would never have taken, and what `discardLocalCopy` is for.
   */
  private onTurnedAway(kind: DocKind, said: string | null): void {
    if (this.destroyed) return;
    if (canWriteDoc(this.meta.role, kind))
      this.setNotSaving(kind, turnedAwayNotice(kind, said, this.serverName, !isRefusedHere(this.meta)));
    else void this.discardLocalCopy(kind);
  }

  /**
   * The server keeps a document from this build because it is written in a layout the build does
   * not read, and the room has stopped asking. Said like any other reason why what is made here
   * does not reach the server; and with nothing of the project on this device there is nothing to
   * open either, as for a document the server holds more of than it loads.
   */
  private onOutdated(kind: DocKind): void {
    if (this.destroyed) return;
    if (kind === 'project' && this.store.isEmpty()) this.setMeta({ busy: false, denied: true });
    this.setNotSaving(kind, NEEDS_NEWER_VERSION);
  }

  /**
   * A socket keeps failing to open, and a browser cannot see why. So ask over HTTP. If the link is
   * no longer good, it has been withdrawn. If it is, the answer also says whether the server could
   * open the document at all: one that it holds more of than it loads stays shut however often we
   * knock, and is said to be. Otherwise the server is at capacity (too many connections from this
   * address, a full room, too many documents open) and knocking again will get us in.
   */
  private async whyRefused(kind: DocKind): Promise<void> {
    this.turnedDown.add(kind);
    const { token, at: server } = this;
    if (this.probing || this.destroyed || !token || !server) return;
    this.probing = true;
    const info = await this.inquire(token, server);
    this.probing = false;
    // What was said of a link that this session does not run on any more says nothing of the one it has.
    if (this.destroyed || !this.providers.length || token !== this.token || server !== this.at) return;
    if (info === 'deleted') {
      this.closeRooms();
      this.projectDeleted(this.meta.role === 'owner');
    } else if (info === 'refused') {
      this.closeRooms();
      // What the server refused is the token it accepted for this session: the one that is stored.
      this.loseAccess(info);
    } else if (info === 'unreachable') {
      // A server that does not answer is not known to be keeping a place from us: `busy` is over
      // until it says so again.
      if (server.explicit) this.setMeta({ online: false, away: server.trouble });
      if (this.store.isEmpty()) this.setMeta({ denied: true, online: false, busy: false });
      else if (this.meta.busy) this.setMeta({ busy: false });
    } else {
      // One answer covers every room that was refused while it was on its way.
      for (const room of this.turnedDown) this.judgeRefusal(room, info);
    }
  }

  private judgeRefusal(kind: DocKind, info: ProjectInfo): void {
    const provider = this.provider(kind);
    if (!provider) return;
    const tooLarge = tooLargeNotice(kind, this.serverName);
    if (availabilityOf(info, kind) === 'too-large') {
      provider.patient = true;
      // There is no place to wait for. And with nothing of the project on this device there is
      // nothing to open either: an empty document is not the project, and whatever was made in
      // one would be merged into the project the day the server loads it again.
      this.waiting.delete(kind);
      if (kind === 'project') {
        const denied = this.store.isEmpty();
        if (this.meta.busy || this.meta.denied !== denied) this.setMeta({ busy: false, denied });
      }
      this.setNotSaving(kind, tooLarge);
      return;
    }
    if (this.unsaved[kind] === tooLarge) {
      // Whoever runs the server has made room for the document: back to knocking as usual.
      provider.patient = false;
      this.setNotSaving(kind, null);
    }
    const busy = `${atStart(this.serverName.full)} is busy. Still trying to connect…`;
    this.waitFor(kind, this.store.isEmpty() ? null : busy);
  }

  /**
   * The server would not take changes this device made to a document it may only read: they were
   * made while the role was not known, or behind the interface's back. They live on in the local
   * copy, which now differs from what everyone else has, and a CRDT cannot take them back out. So
   * the copy is dropped and the project is opened again from the server's state.
   */
  private async discardLocalCopy(kind: DocKind): Promise<void> {
    if (this.reloading || this.destroyed) return;
    const key = `${this.id}:${kind}`;
    const again = performance.now() - (discarded.get(key) ?? -Infinity) < DISCARD_AGAIN_MS;
    discarded.set(key, performance.now());
    if (again) {
      // Reloading did not make the copy match, so doing it again would only loop.
      console.warn(`[session] the server keeps rejecting local changes to the ${kind} document`);
      return;
    }
    this.reloading = true;
    toast(
      `Changes made here were not saved: you have ${ACCESS_NAME[this.meta.role]} access. Loading the shared version…`,
      'error',
    );
    this.closeRooms();
    // Another tab holding the same database open delays the deletion; do not wait on it for ever.
    // (Reopening queues behind the deletion either way, so the stale copy is never read back.)
    await Promise.race([this.device?.clear(kind), new Promise((r) => setTimeout(r, 2000))]);
    if (!this.destroyed) this.onReload();
  }

  /**
   * Publish a local-only project to the server it can be shared from: the home server, or in the
   * hosted editor the person's own. The server assigns a new id, so the project (documents and
   * media) is moved under it. Returns the new id to navigate to. Other tabs that have the project
   * open go there by themselves, and what is under the old id is deleted once everyone has left it.
   * Asked for again while it is under way, here or in another tab, it is still one project that
   * comes of it.
   */
  publish(): Promise<string> {
    // Until it is done nobody is to tidy up behind it, also when this session is closed meanwhile.
    const letGo = holdOpen(this.id);
    return oneAtATime(`publish.${this.id}`, () => this.publishOnce()).finally(letGo);
  }

  private async publishOnce(): Promise<string> {
    if (this.meta.shared) return this.id;
    // It may have been done while this waited for its turn, here or in another tab, and this tab may
    // have left the project since.
    const there = this.moved ?? moves.to(this.id);
    if (there && registry.get(there)) {
      if (!this.destroyed) this.followMove();
      return there;
    }
    const place = await publishPlace(true);
    if (!this.destroyed) this.notePlace(place);
    const { server } = place;
    if (place.state !== 'ready' || !server)
      throw place.state === 'ready' || place.state === 'away'
        ? new NotReached(cannotReach(nameServer(null)))
        : new Error(NOT_PUBLISHED[place.state]);
    await this.finishTake();
    // An import still being read, or copied to the device, is written under the id this project is
    // about to leave. Let it land first, so that it moves along with everything else.
    if (this.importing.size || this.media.saving) {
      toast('Still saving imported media on this device. Publishing as soon as that is done…');
      await this.importsSettled();
      if (this.destroyed) throw new Error('The project was closed before it could be published.');
    }
    const name = this.store.get().settings.name;
    const { id, token } = await server.createProject(name, place.key);
    // Nothing is in it, and nobody else knows of it.
    const takeBack = (): void => void server.deleteProject(id, token).catch(() => {});
    // Another tab was a moment quicker, and one project goes to one place.
    if (this.moved) {
      takeBack();
      return this.moved;
    }
    try {
      for (const [kind, doc] of [
        ['project', this.doc],
        ['review', this.reviewDoc],
      ] as const) {
        // Another tab may have stored changes that this one has not seen.
        const copy = await storedDoc(this.id, kind);
        Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
        if (kind === 'project') forgetUploads(copy);
        await mergeStored(id, kind, copy);
        copy.destroy();
      }
    } catch (err) {
      console.warn('[session] the project could not be stored under its new id', err);
      void deleteLocalProject(id);
      takeBack();
      throw new Error(NO_ROOM_TO_PUBLISH);
    }
    const s = this.store.get().settings;
    registry.upsert({
      id,
      name,
      token,
      role: 'owner',
      ...(server.explicit && { server: server.base, serverId: server.serverId! }),
      width: s.width,
      height: s.height,
      fps: s.fpsNum / s.fpsDen,
    });
    registry.insist(id);
    // In this order: whoever hears of the note finds the project it leads to on the list, and
    // whoever sees the old one leave the list finds the note. And whatever is not under the new id
    // when this tab is closed from here on is brought there at the next start (`sweepMoved`).
    this.moved = id;
    moves.leave(this.id, id);
    registry.remove(this.id);
    // While the list is not stored, the old project is the one that is there after a reload, and it
    // keeps its files.
    await moveProjectMedia(this.id, id, !registry.saved());
    // What was changed here since it was copied.
    await this.carryDocs(id);
    void deleteMoved(this.id, id);
    return id;
  }

  /**
   * A link that lets somebody else into the project. It carries the address the server has at
   * this moment, which for a server on somebody's computer can change from one day to the next.
   */
  async inviteLink(role: Role): Promise<string> {
    const { token, at: server } = this;
    if (!token) throw new Error('This project is not shared.');
    if (!server) throw new NotReached(cannotReach(this.serverName));
    const { link, address } = await makeInvite(server, this.id, token, role, this.serverName);
    if (server.explicit || !server.base) this.noteAddress(address);
    return link;
  }

  /** The project was left. What comes into it from now on is kept nowhere. */
  get left(): boolean {
    return this.destroyed;
  }

  destroy(): void {
    if (this.destroyed) return;
    // Known while the connection is there to say so. Of what is `unsaved` the person was asked.
    const matters = this.canComment && !this.isConfirmed && this.unsavedHere() !== 'unsaved';
    this.destroyed = true;
    this.closing.abort();
    this.transfers.stop();
    for (const u of this.unsubs) u();
    if (this.registryTimer) clearTimeout(this.registryTimer);
    if (this.presenceTimer) clearTimeout(this.presenceTimer);
    if (this.presenceRepeat) clearTimeout(this.presenceRepeat);
    if (this.mediaTimer) clearTimeout(this.mediaTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.overlapsTimer) clearTimeout(this.overlapsTimer);
    this.flushRegistry();
    this.stopFollowingServer();
    for (const player of this.players()) player.dispose();
    for (const p of this.providers) p.destroy();
    this.departed.destroy();
    this.arriving.destroy();
    this.outgoing.destroy();
    this.news.destroy();
    this.peers.destroy();
    this.awareness.destroy();
    // What is under way comes to its end. Until then the files of the project are in use, and other
    // tabs hear of what becomes of it.
    const { device } = this;
    const gone = this.moved !== null || (this.offDevice && !this.isBinned);
    const storing = gone ? device?.rest() : this.storeTheLast(matters);
    const media = [this.media.savesSettled(), this.media.stopProxies()];
    void Promise.allSettled([this.carrying, storing, ...media]).then(async () => {
      await device?.rest();
      device?.leave();
      this.letGo();
    });
    this.media.destroy();
    this.loudness.dispose();
    this.speech.dispose();
    this.thumbs.dispose();
    this.store.destroy();
    this.review.destroy();
    this.doc.destroy();
    this.reviewDoc.destroy();
    this.listeners.clear();
  }

  /**
   * The project is left, and what was just changed may still be on its way to this device. Where
   * that comes to nothing after all, the person has not been asked, and is told, unless it does not
   * matter: the server has it.
   */
  private async storeTheLast(matters: boolean): Promise<void> {
    const { name } = this.store.root().settings;
    const stop = matters ? guardLeaving(() => 'saving') : null;
    if (!(await this.device?.finish()) && this.device && matters)
      toast(`Your last changes to “${name}” could not be saved on this device.`, 'error');
    stop?.();
  }

  // ──────────────────────────────────────────────────────────────── meta ──

  getMeta = (): SessionMeta => this.meta;

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private setMeta(patch: Partial<SessionMeta>): void {
    const { shared } = this.meta;
    this.meta = { ...this.meta, ...patch };
    if (shared !== this.meta.shared) {
      this.followTabs(shared);
      this.media.noteAssets(this.store.get().assets, this.meta.shared);
    }
    for (const fn of Array.from(this.listeners)) fn();
  }

  /**
   * Whether this person can change the project: their role allows it, and the project is of a
   * layout this version writes. Every control and every command asks here, so one answer puts the
   * whole editor out of reach of a project that a newer version has changed.
   */
  get canEdit(): boolean {
    return mayEdit(this.meta);
  }

  /**
   * The link this session was opened with is still waiting for the server's verdict. It is kept
   * nowhere on this device until then, so whoever handed it over must hold on to it.
   */
  get linkPending(): boolean {
    return this.offered !== null || this.named !== null;
  }

  get canComment(): boolean {
    return canComment(this.meta.role);
  }

  get player(): Player | null {
    return this.meta.player;
  }

  renameUser(name: string, color?: string): void {
    const user = {
      ...this.meta.user,
      // Cut to what everyone else would make of it anyway.
      name: name.trim() ? displayName(name) : this.meta.user.name,
      color: color ?? this.meta.user.color,
    };
    // The colour somebody has only here, because theirs was taken, is none they have chosen.
    setUser({ ...user, color: color ?? getUser().color });
    // Their other tabs go by the first of them, which is this one from now on.
    if (color)
      for (const p of this.peers.get())
        if (p.user.id === user.id && p.since) this.since = Math.min(this.since, p.since - 1);
    this.showUser(user);
    this.colorsSeen = '';
    this.takeColor();
  }

  private showUser(user: PresenceState['user']): void {
    this.setMeta({ user });
    this.presence = { ...this.presence, user, since: this.since };
    this.announce();
  }

  /** No two people in the project have the same colour while another one is free: see `colorAmong`. */
  private readonly takeColor = (): void => {
    const { user } = this.meta;
    // Somebody who has just gone is still shown, and may be back in a moment.
    const others = [...this.peers.get(), ...this.departed.get()].map((p) => ({
      ...p.user,
      since: p.since ?? 0,
    }));
    // They move their pointers and playheads many times a second, and none of that is about this.
    const seen = others.map((o) => `${o.id} ${o.color} ${o.since}`).join();
    if (seen === this.colorsSeen) return;
    this.colorsSeen = seen;
    const color = colorAmong({ ...user, since: this.since }, others);
    if (color !== user.color) this.showUser({ ...user, color });
  };

  /**
   * Put another project in the place of the open one: a version brought back, a project file
   * loaded over it. Every such replacement goes through here, because more than the document has
   * to come out right. It is one undo step; where the frame rate changes with it, comments and
   * this device's view follow, as they do for a rate set in the project settings; and media the
   * server already holds stays known as uploaded, whatever the incoming project remembers. Everybody
   * else in the project is told who did it: with the version of this name, or with a project file.
   */
  replaceProject(next: Project, version?: string): void {
    const project = keepUploads(next, this.store.get());
    // Told first: whoever misses a clip after that knows what it went with (`watchTaken`).
    this.tell(
      version === undefined
        ? { kind: 'replaced', name: next.settings.name }
        : { kind: 'restored', name: version },
    );
    withFrameRate(this, () => this.store.replaceAll(project));
  }

  /**
   * Resolves true once the server has everything this person made, and false when it has not said
   * so within `ms`, or the project is closed before that.
   */
  whenSettled(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (): void => {
        const settled = this.settled.get();
        clearTimeout(timer);
        stop();
        this.closing.signal.removeEventListener('abort', done);
        resolve(settled);
      };
      const timer = setTimeout(done, ms);
      const stop = this.settled.subscribe(done);
      this.closing.signal.addEventListener('abort', done);
      if (this.settled.get() || this.destroyed) done();
    });
  }

  /** Let everybody in the project know of something this person did, once, and this person too. */
  private tell(item: Item): void {
    this.showNews(null, this.news.tell(item));
  }

  /** Tell whoever has `ids` in hand that this person took them away: see `watchTaken`. */
  took(ids: string[]): void {
    this.news.tell({ kind: 'took', ids });
  }

  /** This person, as the others know them: by the same id in every tab. */
  get self(): PresenceUser {
    return this.meta.user;
  }

  private showNews(who: string | null, item: PresenceNews): void {
    const notice = noticeOf(this, who, item);
    if (notice) toast(notice.text, 'info', notice.action);
  }

  // ────────────────────────────────────────────────────────────── player ──

  /** The project as it should currently be drawn (including an in-flight drag preview). */
  effectiveProject(): Project {
    return useUI.getState().preview ?? this.store.get();
  }

  attachCanvas(canvas: HTMLCanvasElement): Player {
    this.meta.player?.dispose();
    const found = this.thumbs.pictures.files;
    const player = new Player(canvas, this.effectiveProject(), this.previewResolver(), found);
    player.speech = this.speech;
    let last = -1;
    player.onFrame((frame) => {
      // Presence updates are throttled; a frame-accurate playhead is not needed by peers.
      if (frame !== last) {
        last = frame;
        this.setPresence({ playhead: frame });
      }
    });
    player.subscribe(() => {
      this.setPresence({ playing: player.getState().playing });
      oneSounds(player, this.meta.monitor);
    });
    // Sound the mixer could not play is kept with what else is known of the media, for the clip
    // to say where it lies. The mixer speaks of the project it plays, a drag in flight included.
    player.onAudioProblem = (problem) => this.thumbs.heard(problem, player.getProject());
    this.setMeta({ player });
    return player;
  }

  detachCanvas(): void {
    this.meta.player?.dispose();
    this.setMeta({ player: null });
  }

  /**
   * The source monitor's picture gets a player of its own, which shows one file at a time (see
   * `sourceProject`). It is nobody else's business: nothing of it is announced. What one listens
   * with, the volume and so on, is that of the timeline.
   */
  attachMonitor(canvas: HTMLCanvasElement): Player {
    this.meta.monitor?.dispose();
    const found = this.thumbs.pictures.files;
    const monitor = new Player(canvas, NO_FILE, this.previewResolver(), found, { stays: true });
    monitor.speech = this.speech;
    monitor.onAudioProblem = (problem) => this.thumbs.heard(problem, monitor.getProject());
    const like = this.meta.player?.getState();
    if (like) {
      monitor.setVolume(like.volume);
      monitor.setMuted(like.muted);
      monitor.setQuality(like.quality);
      monitor.setStepSound(like.stepSound);
    }
    monitor.subscribe(() => oneSounds(monitor, this.meta.player));
    this.setMeta({ monitor });
    return monitor;
  }

  detachMonitor(): void {
    this.meta.monitor?.dispose();
    this.setMeta({ monitor: null });
  }

  /** The timeline's player and the source monitor's, those there are. */
  players(): Player[] {
    return [this.meta.player, this.meta.monitor].filter((p): p is Player => !!p);
  }

  /** Stop whatever is playing, the timeline or a file. */
  hush(): void {
    for (const player of this.players()) player.pause();
  }

  /**
   * Hand the player the project as it should be drawn now: the timeline that is open, as the store
   * or a drag in flight has it. The store makes a new project of every change, also of one inside a
   * compound clip that the open timeline never shows. Such a project is the same to the player as
   * the one it has, and it is left with that: nothing is drawn again or looked through for it.
   *
   * While a drag holds the last shot somewhere else the film can be shorter, and the playhead comes
   * back with its end. It is that of the film as it was before the drag which counts: given up, or
   * brought back to its place, the drag leaves the playhead where it stood.
   */
  private pushProjectToPlayer(): void {
    const player = this.meta.player;
    if (!player) return;
    const next = this.effectiveProject();
    const stood = player.getFrame();
    // Somebody has taken it somewhere else since, or it runs.
    if (stood !== this.rested?.left || player.getState().playing) this.rested = null;
    const held = useUI.getState().preview !== null;
    if (held) this.rested ??= { on: player.getProject(), frame: stood, left: stood };
    if (!showsTheSame(player.getProject(), next)) player.setProject(next);
    if (!this.rested) return;
    const back = keptPlayhead(this.rested.on, next, this.rested.frame);
    if (back !== player.getFrame() && !player.getState().playing) player.seek(back);
    this.rested = held ? { ...this.rested, left: player.getFrame() } : null;
  }

  // ──────────────────────────────────────────────────────────── presence ──

  /**
   * Merge fields into our presence. Coalesced to ~12 updates a second: every announcement goes
   * through here, and the server passes over what comes faster than twenty a second.
   */
  setPresence(patch: Partial<PresenceState>): void {
    Object.assign(this.pendingPresence, patch);
    if (this.presenceTimer || this.destroyed) return;
    this.presenceTimer = setTimeout(this.announcePending, 80);
  }

  private announcePending = (): void => {
    if (this.presenceTimer) clearTimeout(this.presenceTimer);
    this.presenceTimer = null;
    // Someone on the main timeline says nothing about it, as a client from before there were
    // compound clips does not.
    const { seq, ...rest } = { ...this.presence, ...this.pendingPresence };
    this.presence = seq === undefined ? rest : { ...rest, seq };
    this.pendingPresence = {};
    this.announce();
  };

  private announce(): void {
    if (!this.destroyed) this.awareness.setLocalState(published(this.presence));
  }

  /**
   * The server passed over a presence update because they came faster than it relays them. If that
   * was the last one of a gesture, everyone else goes on seeing the state before it, so the state
   * is said once more when the rush is over: once, however many updates were passed over.
   */
  private onPresenceIgnored(reason: string): void {
    if (reason !== PRESENCE_TOO_FAST || this.presenceRepeat || this.destroyed) return;
    this.presenceRepeat = setTimeout(() => {
      this.presenceRepeat = null;
      this.announce();
    }, PRESENCE_REPEAT_MS);
  }

  // ─────────────────────────────────────────────────────────────── media ──

  /**
   * Import files into the media pool. They are one step to undo, whatever else is done while they
   * are read: `step`, which more can be put into that belongs to the import. Returns the assets that
   * are in the project at the end. When the step is taken back meanwhile, that is the end of the
   * import, and there are none. What there is to say of any of the files is said in one message, which
   * counts in the files of `beside`: those that were chosen along with them and are none for the pool.
   */
  async importFiles(files: File[], options: ImportOptions = {}): Promise<Asset[]> {
    if (!this.canEdit) {
      refuseEdit(this.meta, 'error');
      return [];
    }
    return this.whileRead(this.takeIn(files, options));
  }

  /** Files are being read until `taking` has ended: the project is not published or left without them. */
  private async whileRead<T>(taking: Promise<T>): Promise<T> {
    // Until a file has been read, the device has nothing of it.
    const read = guardLeaving(() => 'import');
    this.importing.add(taking);
    try {
      return await taking;
    } finally {
      this.importing.delete(taking);
      read();
    }
  }

  /** Resolves once no import is being read any more, and what came of them is on this device. */
  private async importsSettled(): Promise<void> {
    while (this.importing.size) await Promise.allSettled(this.importing);
    await this.media.savesSettled();
  }

  private async takeIn(
    files: File[],
    { folderId = null, step = this.store.openStep(), beside = { total: 0, refused: [] } }: ImportOptions,
  ): Promise<Asset[]> {
    const created: Asset[] = [];
    const refused = [...beside.refused];
    const flawed: (Flawed & { asset: Asset })[] = [];
    // The pool has the newest import on top, and below each other the files of one in the order
    // they were chosen in: each counts as a moment older than the one chosen before it.
    const came = importedAt(Object.values(this.store.get().assets), files.length, Date.now());
    const read = async (file: File) => {
      const probe = await probeFile(file);
      return { probe, thumb: await fitPoster(probe.asset.thumb) };
    };
    // Several are read at a time, and they come in one by one in the order they were chosen in.
    await inTurn(files, READ_AT_ONCE, read, (file, got, i) => {
      if ('failed' in got) {
        refused.push(refusalOf(file.name, got.failed));
        return true;
      }
      const { probe, thumb } = got.ok;
      // Reading the file took a while, and the project has gone on meanwhile.
      const over = this.endOfImport(step, files.length - i);
      if (over) {
        toast(over, 'info');
        return false;
      }
      try {
        const asset: Asset = {
          ...probe.asset,
          thumb,
          id: newId(),
          folderId,
          createdAt: came - created.length,
          createdBy: this.meta.user.name,
          ...madeAt(file),
          uploaded: false,
        };
        // The file serves the asset from memory at once, so it joins the pool now instead of
        // after every file of the batch has been copied to the device. One undo step for the batch.
        this.keep(asset, file);
        this.store.commit([{ op: 'addAsset', asset }], { into: step });
        created.push(asset);
        flawed.push({ asset, undecodable: probe.undecodable });
      } catch (err) {
        // One that cannot be taken in does not keep out those behind it.
        refused.push(refusalOf(file.name, err));
      }
      return true;
    });
    // Somebody can have taken out one of the first while the last were read.
    const { assets } = this.store.root();
    // An import that ended early is told of as far as it came. Of one that was undone nothing came in.
    const looked = beside.total + created.length + refused.length - beside.refused.length;
    this.say(
      {
        total: this.store.takenBack(step) ? refused.length : looked,
        refused,
        flawed: flawed.filter(({ asset }) => assets[asset.id]),
      },
      step,
    );
    return created.filter((a) => assets[a.id]);
  }

  /** Why the `left` files of an import that are still to come do not come any more, or null while they do. */
  private endOfImport(step: OpenStep, left: number): string | null {
    const [more, were] = left === 1 ? ['1 more file', 'was'] : [`${left} more files`, 'were'];
    if (this.destroyed)
      return `${more} for “${this.store.root().settings.name}” ${were} not imported, because the project was closed.`;
    if (!this.canEdit) return `${refusalNotice(this.meta)} ${more} ${were} not imported.`;
    if (this.store.takenBack(step)) return `The import was undone, so ${more} ${were} not imported.`;
    return null;
  }

  /**
   * Say what there is to say of an import, and return whether there was anything. Of one that ends
   * after the project was left it is said wherever the person is by then, with the project's name.
   */
  private say(outcome: ImportOutcome, step?: OpenStep): boolean {
    const left = this.destroyed ? this.store.root().settings.name : undefined;
    return importReports.tell({ ...outcome, left }, step);
  }

  /** Hand an imported file to the media store. If the device cannot keep it, that is said (`Unstored`). */
  private keep(asset: Asset, file: File): void {
    // Said ahead of the file's card in the pool, which would show as offline until the upload begins.
    if (this.media.connected) {
      this.outgoing.bring(asset.id);
      this.announcePending();
    }
    void this.media.import(asset.id, file).then((result) => {
      // A part that cannot be read is said by whichever comes upon it first, the copy or the upload.
      if (result !== 'saved' && result !== 'part') this.unstored.add(asset, result);
    });
  }

  /** Whether an imported file is still without a good copy on this device, and that is worth a word. */
  private lacksCopy(id: ID, result: SaveResult): boolean {
    const asset = this.store.root().assets[id];
    if (!asset) return false;
    if (result === 'changed') return true;
    if (this.meta.shared && asset.uploaded) return false;
    if (result === 'part') return this.media.get(id).partUnread;
    if (result === 'unreadable') return true;
    // The project is not kept here, or it is at another id by now, where the file goes along. The
    // server gets it either way, and leaving the page asks until it has.
    if (this.meta.leftDevice || this.meta.movedTo) return false;
    return this.media.get(id).unsaved === 'failed';
  }

  /**
   * Swap the file behind an asset (relink offline media, or replace a shot with a new version).
   * The new file becomes a new asset and every clip is repointed in the same undo step, so
   * collaborators fetch the new media instead of keeping a stale copy under the old id. Every clip
   * is every clip of the project, whichever timeline is open.
   */
  async replaceAsset(assetId: string, file: File): Promise<Asset | null> {
    const old = this.store.get().assets[assetId];
    if (!old) return null;
    if (!this.canEdit) {
      refuseEdit(this.meta, 'error');
      return null;
    }
    return this.whileRead(this.exchange(old, file));
  }

  private async exchange(old: Asset, file: File): Promise<Asset | null> {
    try {
      const probe = await probeFile(file);
      if (probe.asset.kind !== old.kind) {
        toast(`"${file.name}" is ${probe.asset.kind}, but "${old.name}" is ${old.kind}.`, 'error');
        return null;
      }
      const thumb = await fitPoster(probe.asset.thumb);
      // Reading the file took a while, and the project has gone on meanwhile.
      const over = this.endOfExchange(old);
      if (over) {
        toast(over, 'info');
        return null;
      }
      const asset: Asset = {
        ...probe.asset,
        thumb,
        id: newId(),
        folderId: old.folderId,
        createdAt: Date.now(),
        createdBy: this.meta.user.name,
        ...madeAt(file),
        uploaded: false,
      };
      this.keep(asset, file);
      // Every clip of the file, on the main timeline and inside every compound clip.
      this.store.commit([
        { op: 'addAsset', asset },
        ...repointEdits(this.store.get(), old.id, asset.id),
        { op: 'removeAsset', id: old.id },
      ]);
      const told = this.say({
        total: 1,
        refused: [],
        flawed: [{ asset, undecodable: probe.undecodable }],
        replacing: old.name,
      });
      if (!told) sayDone(this, `Replaced "${old.name}" with "${asset.name}".`, 'info');
      if (hiddenInFile(this.store.get(), asset.id)) sayDone(this, PLACED_ON_OTHER, 'info');
      if (old.duration > 0 && asset.duration > 0 && asset.duration < old.duration - 0.05) {
        sayDone(
          this,
          'The new file is shorter than the old one; clips that run past its end will hold the last frame.',
          'info',
        );
      }
      return asset;
    } catch (err) {
      this.say({
        total: 1,
        refused: [refusalOf(file.name, err)],
        flawed: [],
        replacing: old.name,
      });
      return null;
    }
  }

  /** Why a file that was read to take the place of `old` does not take it any more, or null while it does. */
  private endOfExchange(old: Asset): string | null {
    const file = `“${old.name}”`;
    if (this.destroyed)
      return `${file} in “${this.store.root().settings.name}” was not replaced, because the project was closed.`;
    if (!this.canEdit) return `${refusalNotice(this.meta)} ${file} was not replaced.`;
    if (!this.store.root().assets[old.id])
      return `${file} was taken out of the project meanwhile, so it was not replaced.`;
    return null;
  }

  private scheduleMediaSync(): void {
    if (this.mediaTimer || this.destroyed) return;
    this.mediaTimer = setTimeout(() => {
      this.mediaTimer = null;
      this.syncMedia();
    }, 500);
  }

  /**
   * Upload what only we have; fetch what only the server has. The queue runs a few at a time,
   * starting with what the timeline needs soonest, and tries again what fails.
   */
  private syncMedia(): void {
    if (!this.media.connected || this.destroyed) return;
    // The timeline that is open and its playhead say what is wanted soonest; the files are those of
    // the whole project either way.
    const p = this.store.get();
    const playhead = Math.floor(this.meta.player?.getFrame() ?? 0);
    const wanted: Transfer[] = [];
    for (const a of Object.values(p.assets)) {
      const st = this.media.get(a.id);
      if (st.local && !a.uploaded) {
        if (this.canEdit) wanted.push({ kind: 'upload', assetId: a.id });
      } else if (!st.local && a.uploaded && a.size < 4 * 1024 ** 3) {
        // Stills and LUTs are fetched whole by the engine anyway; cache timed media up to 4 GB.
        wanted.push({ kind: 'download', assetId: a.id });
      } else if (!st.local && !a.uploaded && this.canEdit && !this.notHeld.has(a.id)) {
        wanted.push({ kind: 'check', assetId: a.id });
      }
    }
    const queue = soonestFirst(wanted, p, playhead);
    // Whoever sent the link says which files there are and how large they are.
    const most = this.whereabouts?.whose === 'theirs' ? COPIES_OF_OTHERS_MAX : Infinity;
    const isHere = (id: string): boolean => {
      const { local, downloading } = this.media.get(id);
      return local || downloading !== null;
    };
    const downloads = queue.flatMap((t) => (t.kind === 'download' ? [t.assetId] : []));
    const copied = withinRoom(downloads, p.assets, isHere, most);
    this.outgoing.want(queue.filter((t) => t.kind === 'upload').map((t) => t.assetId));
    this.transfers.want(queue.filter((t) => t.kind !== 'download' || copied.has(t.assetId)));
  }

  /**
   * Ask the server about a file that neither this device nor the project knows it to hold. The
   * project can be behind the server: a version from before an upload finished brings the asset
   * back as "not uploaded", and so does undoing its removal, and the person who has the file, whose
   * client would notice, may not be around. Nobody downloads what is not flagged, so without this
   * the media would stay out of reach for everyone. Only someone who may edit can set the flag.
   * A "no" is not asked for twice while the project stays as it is: when the server gets the file
   * later, its uploader says so, and from then on the answer no longer counts (`noteUploads`).
   */
  private async confirmUpload(assetId: string): Promise<TransferResult> {
    const held = await this.media.held(assetId, this.closing.signal);
    if (held === null || this.destroyed) return 'retry';
    const asset = this.store.get().assets[assetId];
    // Flagged or removed while the server was answering: the answer is about an earlier project.
    if (!asset || asset.uploaded) return 'done';
    if (!held) this.notHeld.add(assetId);
    else if (this.canEdit) {
      this.store.commit([{ op: 'updateAsset', id: assetId, patch: { uploaded: true } }], { undoable: false });
    }
    return 'done';
  }

  /**
   * The server does not hold a file that the project says is uploaded. It clears away media that
   * nothing has referred to for long enough, and an asset can come back later than that: by an
   * undo in a session that was open all the while, or with a project file. Someone who may edit
   * takes the flag back. Everyone is then told the truth, that the media is offline, and whoever
   * still has the file on their device uploads it again, as they would a new one. Returns whether
   * the flag was taken back.
   */
  private serverLacks(assetId: string): boolean {
    if (this.destroyed || !this.canEdit || !this.store.get().assets[assetId]?.uploaded) return false;
    // The server has just said no: it is not asked again until the project says otherwise.
    this.notHeld.add(assetId);
    this.store.commit([{ op: 'updateAsset', id: assetId, patch: { uploaded: false } }], { undoable: false });
    return true;
  }

  /** Tell everybody whether a part of a file cannot be read where it is, which nothing else says to them. */
  private notePartUnread(assetId: string, partUnread: boolean): void {
    if (!this.canEdit || (this.store.get().assets[assetId]?.partUnread ?? false) === partUnread) return;
    this.store.commit([{ op: 'updateAsset', id: assetId, patch: { partUnread } }], { undoable: false });
  }

  /** Try an asset's failed upload or download again now instead of when its turn comes round. */
  retryTransfer(assetId: string): void {
    if (this.media.get(assetId).partUnread)
      void this.media.readAgain(assetId).then((isHere) => isHere && this.notePartUnread(assetId, false));
    this.transfers.retryNow(assetId);
    this.syncMedia();
  }

  // ──────────────────────────────────────────────────────────── registry ──

  private scheduleRegistry(): void {
    if (this.registryTimer || this.destroyed) return;
    this.registryTimer = setTimeout(() => {
      this.registryTimer = null;
      this.flushRegistry();
    }, 1500);
  }

  private flushRegistry(): void {
    // The project list tells how long the project is: its main timeline, whichever one is open.
    const p = this.store.root();
    if (this.store.isEmpty()) return;
    // A project reached through a link is listed once the server has accepted the link, not before.
    if (this.token && !registry.get(this.id)) return;
    // Published, it is on the list under the id it has now, and this one is never to come back.
    // Another tab may have done that a moment ago, and this one is about to hear of it.
    if (this.moved || moves.to(this.id)) return;
    // Deleted from this device in another tab, it is on no list until the person keeps it there.
    if (this.offDevice) return;
    const s = p.settings;
    const firstThumb = Object.values(p.assets).find((a) => isPoster(a.thumb))?.thumb ?? null;
    const entry = {
      id: this.id,
      name: s.name,
      width: s.width,
      height: s.height,
      fps: s.fpsNum / s.fpsDen,
      duration: framesToSeconds(sequenceEnd(p), s),
      thumb: firstThumb,
      updatedAt: Date.now(),
    };
    if (!this.deleted) registry.upsert(entry);
    // What is here of a project that its owner deleted is a local project from now on.
    else registry.unlink(this.id, { ...entry, ...(this.deleted.notice && { deletedByOwner: true }) });
  }
}
