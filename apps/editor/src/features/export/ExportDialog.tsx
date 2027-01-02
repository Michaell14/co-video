import { CircleAlert, CircleCheck, Download, Film, Info, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import {
  closedRange,
  describeFps,
  formatBytes,
  formatClock,
  formatTimecode,
  framesToSeconds,
  rootOf,
  FRAME_RATE_PRESETS,
  sameMarks,
  sequenceEnd,
  speechFiles,
  type Fps,
  type ID,
  type MarkedRange,
  type Project,
} from '@tandem/core';
import {
  AUDIO_CODEC_LABELS,
  checkExportMedia,
  CONTAINER_LABELS,
  exportProject,
  ExportCancelled,
  fileTypeOf,
  GIF_SECONDS,
  hasAudibleAudio,
  isSoundFile,
  leavesNoise,
  probeEncoders,
  suggestBitrate,
  VIDEO_CODEC_LABELS,
  type CodecSupport,
  type ExportContainer,
  type ExportDynamicRange,
  type ExportProgress,
  type ExportSettings,
  type ExportWarning,
} from '@tandem/engine';
import { useArriving, usePlayerState, useProject, useServerName, useSession } from '../../session/hooks';
import { guardLeaving } from '../../session/leaving';
import { atStart } from '../../session/serverName';
import { cmd, downloadBlob } from '../../state/commands';
import { markedInThisVisit } from '../../state/keepMarks';
import { enterSequence, leaveSequence, markMain, rangeOfMain } from '../../state/sequences';
import { useUI } from '../../state/ui';
import { Button, Dialog, NumberField, Segmented, Select, tip, toast } from '../../ui/core';
import { describeSize } from '../../ui/labels';
import { spendKeys } from '../../ui/layers';
import { inside } from '../collab/place';
import { onboarding } from '../guide/onboarding';
import { Row } from '../inspector/controls';
import { missingParts } from '../timeline/missingParts';
import { keepAwake } from './awake';
import { findBlack, type Black } from './black';
import { BlackNotice } from './BlackNotice';
import { HiddenNotice } from './HiddenNotice';
import { chaptersOf } from './chapters';
import { ChaptersRow } from './ChaptersRow';
import { askEncoder, encodingKey } from './encoder';
import {
  describeSound,
  formatOptions,
  nearestRate,
  NO_MP3,
  SOUND_SAYS,
  soundRates,
  whyNoFormat,
} from './formats';
import {
  awaitedNotice,
  comingNotice,
  compoundAt,
  groupProblems,
  hasUnseen,
  knownLosses,
  refusalNotice,
  usableCodec,
  whyExportFailed,
  type EncoderVerdict,
  type ProblemPlace,
} from './plan';
import {
  GIF_SAYS,
  GIF_SIDES,
  gifHeavy,
  gifRate,
  gifSize,
  gifTooLong,
  useGifBytes,
  type GifSide,
} from './gif';
import {
  gives,
  heightsFor,
  playsLess,
  presetsFor,
  sizeAt,
  type AudioCodec,
  type Draft,
  type Quality,
  type VideoCodec,
} from './presets';
import { listeningFor } from './listening';
import { describeRange } from './range';
import './export.css';

type Phase =
  | { kind: 'idle' }
  /** Everything is chosen, and the export begins by itself when these files have come. */
  | { kind: 'waiting'; files: ID[] }
  | { kind: 'running'; progress: ExportProgress; warnings: ExportWarning[] }
  | {
      kind: 'done';
      blob: Blob | null;
      name: string;
      seconds: number;
      bytes: number | null;
      warnings: ExportWarning[];
    }
  | { kind: 'error'; message: string };

/** How many timecodes one problem lists before the rest are only counted. */
const MAX_PLACES = 8;
/** And how many different answers of a decoder: a file rarely fails in more than one way. */
const MAX_CAUSES = 2;
/** How long after a look at the media that found no connection to the server the next one is taken. */
const LOOK_AGAIN_MS = 3000;
const isUnreachable = (w: ExportWarning): boolean => w.reason === 'unreachable';

/**
 * Export problems, one entry for each file and fault and for each reason that compound clips show
 * nothing, with the places on the timeline it affects.
 */
function ProblemList({
  warnings,
  project,
  coming,
  onShow,
}: {
  warnings: ExportWarning[];
  /** The main timeline: the clips the problems are named by are on it. */
  project: Project;
  /** What is said of a file that is on its way (see `comingNotice`). */
  coming: (w: ExportWarning) => string | null;
  /** Go to a clip. Left out while an export is running, when leaving would throw it away. */
  onShow?: (place: ProblemPlace) => void;
}) {
  const fps: Fps = project.settings;
  /** Where the problem begins, and the compound clip it is in there, if it is in one. */
  const written = (place: ProblemPlace) => {
    const within = compoundAt(project, place.clipId);
    return (
      <>
        <span className="mono">{formatTimecode(place.frame, fps)}</span>
        {within !== null && <span className="exp__within">{inside(within)}</span>}
      </>
    );
  };
  return (
    <ul className="exp__problems">
      {groupProblems(warnings, coming).map((g) => (
        <li key={g.key}>
          {/* It is read out once with the notice, and not again at every percent. */}
          <span aria-live={g.coming && 'off'}>{g.message}</span>
          {g.causes.slice(0, MAX_CAUSES).map((cause) => (
            <span key={cause} className="exp__cause">
              Cause: <span className="mono">{cause}</span>
            </span>
          ))}
          <span className="exp__places">
            {g.places.slice(0, MAX_PLACES).map((place) =>
              onShow ? (
                <button
                  key={place.clipId}
                  type="button"
                  className="exp__place"
                  onClick={() => onShow(place)}
                  {...tip('Go to this clip')}
                >
                  {written(place)}
                </button>
              ) : (
                <span key={place.clipId} className="exp__place">
                  {written(place)}
                </span>
              ),
            )}
            {g.places.length > MAX_PLACES && <span>and {g.places.length - MAX_PLACES} more</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function ExportDialog({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const server = useServerName();
  // What is exported is the main timeline, with the range that is marked on it, whichever
  // compound clip is open: a range marked inside one is that timeline's own.
  const project = useProject(rootOf);
  const seqPath = useUI((u) => u.seqPath);
  const range = rangeOfMain(seqPath, usePlayerState().range);
  const s = project.settings;
  const hdrProject = s.colorMode !== 'sdr';
  const native: ExportDynamicRange = hdrProject ? (s.colorMode === 'hdr-hlg' ? 'hlg' : 'pq') : 'sdr';
  const subject = { width: s.width, height: s.height, native };
  const [draft, setDraft] = useState<Draft>(() => ({
    container: 'mp4',
    videoCodec: 'avc',
    audioCodec: 'aac',
    height: s.height,
    fps: 'project',
    quality: 'high',
    customMbps: null,
    audioKbps: 192,
    dynamicRange: native,
    range: markedInThisVisit(session) ? 'inout' : 'all',
    hardware: 'no-preference',
    gifSide: 480,
    // The card that was asked for, or the first one, which is the project as it is.
    ...(presetsFor(subject).find((p) => p.id === useUI.getState().exportCard) ?? presetsFor(subject)[0]).sets,
  }));
  const [probed, setProbed] = useState<{ key: string; support: CodecSupport } | null>(null);
  /** Problems found before exporting; null until the first look has finished. */
  const [problems, setProblems] = useState<ExportWarning[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  /** Whether the browser keeps the screen on while the export runs. Null while it has not said. */
  const [awake, setAwake] = useState<boolean | null>(null);
  const abort = useRef<AbortController | null>(null);
  /** The files that were on their way when the last export began, which it is without. */
  const [late, setLate] = useState(session.arriving.get);
  const arriving = useArriving();
  const closed = useRef(false);
  const update = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const content = useRef<HTMLDivElement>(null);
  const summary = useId();

  // Setting up, rendering and the result are one dialog whose buttons come and go. The button
  // that was pressed leaves with its state and would take the keyboard with it, out of the dialog.
  // With each new state it goes to the button that carries on: Done, or Export again after a
  // failure. While the export runs it rests on the dialog itself, where neither Enter nor a
  // habitual Space cancels the render; Cancel is one Tab away. It rests there after a cancel as
  // well: stopping takes a moment to come through, and a second press by someone who is waiting
  // for it must not land on Export and start the render again. And it returns there from Cancel
  // when the file is being put in the place that was picked: that cannot be cancelled any more,
  // and the button is withdrawn.
  const saving = phase.kind === 'running' && phase.progress.phase === 'saving';
  const step = saving ? 'saving' : phase.kind;
  const placed = useRef(step);
  useLayoutEffect(() => {
    if (placed.current === step) return;
    placed.current = step;
    const dialog = content.current?.closest<HTMLElement>('[role="dialog"]');
    const next =
      phase.kind === 'done' || phase.kind === 'error'
        ? dialog?.querySelector<HTMLElement>('.dialog__foot .btn--primary:not(:disabled)')
        : null;
    // The key that brought the state about may still be down and has done its work: held, it does
    // not go on to press the button the keyboard is handed to.
    spendKeys();
    (next ?? dialog)?.focus();
  }, [step, phase.kind]);

  const audioOnly = isSoundFile(draft.container);
  const gif = draft.container === 'gif';
  const hdr = hdrProject && draft.dynamicRange !== 'sdr' && !audioOnly && !gif;
  const { width, height } = gif ? gifSize(s, draft.gifSide) : sizeAt(s, draft.height);
  const rate = gif
    ? gifRate(s)
    : draft.fps === 'project'
      ? { fpsNum: s.fpsNum, fpsDen: s.fpsDen }
      : (FRAME_RATE_PRESETS.find((f) => f.label === draft.fps) ?? { fpsNum: s.fpsNum, fpsDen: s.fpsDen });
  const fps = rate.fpsNum / rate.fpsDen;

  // Ask the browser which encoders it really has for this format, size and bit depth. The answer
  // is kept with the question it belongs to, so a stale one is never taken for the current choice.
  const probeKey = `${draft.container}|${width}x${height}|${hdr}`;
  useEffect(() => {
    let cancelled = false;
    void probeEncoders(draft.container, width, height, hdr).then((sup) => {
      if (!cancelled) setProbed({ key: probeKey, support: sup });
    });
    return () => {
      cancelled = true;
    };
  }, [probeKey, draft.container, width, height, hdr]);
  const support = probed?.key === probeKey ? probed.support : null;
  // What the cards promise is an MP4 in a size for the web, whatever is chosen below them now.
  const [usual, setUsual] = useState<CodecSupport | null>(null);
  useEffect(() => {
    let cancelled = false;
    void probeEncoders('mp4', 1280, 720, false).then((sup) => {
      if (!cancelled) setUsual(sup);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const presets = presetsFor(subject, usual);
  const forSound = presets.find((p) => p.id === 'audio')!.sets;
  // The card can be chosen before the browser has answered, and it is the one for this browser then.
  const noFormat = whyNoFormat(draft.container, usual);
  useEffect(() => {
    if (noFormat) update(forSound);
  }, [noFormat]);
  // Whoever asked for one card has the keyboard on it. The next time the dialog opens it is with the
  // first card again.
  useEffect(() => {
    if (useUI.getState().exportCard)
      content.current?.querySelector<HTMLElement>('.exp__preset[aria-pressed="true"]')?.focus();
    return () => useUI.getState().set({ exportCard: null });
  }, []);
  // A preset or an earlier choice can name a codec this browser cannot encode here (H.264 for a
  // 10-bit HDR export, for one). What is shown, sized and exported is the codec that will be used.
  const videoCodec = usableCodec(draft.videoCodec, support?.video ?? null);
  const audioCodec = usableCodec(draft.audioCodec, support?.audio ?? null) ?? draft.audioCodec;

  const end = sequenceEnd(project);
  const inOut = draft.range === 'inout' && range !== null;
  const marked = useMemo(() => closedRange(project, range), [project, range]);
  const lessThanAll = !marked || marked.in > 0 || marked.out < end;
  const span = inOut ? (marked ?? { in: end, out: end }) : { in: 0, out: end };
  // A range can be marked past the end of the timeline, where the playhead can stand.
  const nothing = span.out <= span.in;
  const seconds = framesToSeconds(Math.max(0, span.out - span.in), s);
  // In whole bits: a tenth of a megabit is not always a whole number of them once multiplied out
  // (4.1 Mbps is not), and an encoder is configured with nothing else.
  const videoBitrate = draft.customMbps
    ? Math.round(draft.customMbps * 1e6)
    : suggestBitrate(width, height, fps, videoCodec ?? draft.videoCodec, draft.quality, hdr);
  const tooLong = gif && gifTooLong(seconds, s);
  // Nothing tells the size of a GIF but making some of it, which goes on while there is time to look.
  const measuring = gif && !nothing && !tooLong && phase.kind === 'idle';
  const gifBytes = useGifBytes(
    project,
    () => session.exportResolver(),
    measuring ? { width, height, from: span.in, to: span.out, fps } : null,
  );
  const estBytes = gif
    ? typeof gifBytes === 'number'
      ? gifBytes
      : 0
    : draft.container === 'wav'
      ? seconds * s.sampleRate * 4
      : (seconds * ((audioOnly ? 0 : videoBitrate) + draft.audioKbps * 1000)) / 8;
  const sounds = useMemo(() => hasAudibleAudio(project), [project]);
  // A film may be silent. A file of its sound alone that is silent is a mistake, or soon taken for one.
  const silent = useMemo(
    () => audioOnly && !nothing && !hasAudibleAudio(project, { in: span.in, out: span.out }),
    [project, audioOnly, nothing, span.in, span.out],
  );
  const less = playsLess(
    {
      container: draft.container,
      hdr,
      video: videoCodec && (VIDEO_CODEC_LABELS[videoCodec] ?? videoCodec),
      audio: sounds ? (AUDIO_CODEC_LABELS[audioCodec] ?? audioCodec) : null,
    },
    support,
    usual,
  );
  const noVideoEncoder = !audioOnly && !gif && support !== null && videoCodec === null;
  const pixels = width * height;

  const settings: ExportSettings = {
    container: draft.container,
    videoCodec: videoCodec ?? draft.videoCodec,
    audioCodec,
    width,
    height,
    fpsNum: rate.fpsNum,
    fpsDen: rate.fpsDen,
    videoBitrate,
    audioBitrate: draft.audioKbps * 1000,
    range: inOut ? span : null,
    includeVideo: !audioOnly,
    includeAudio: !gif,
    dynamicRange: hdr ? draft.dynamicRange : 'sdr',
    keyFrameInterval: 2,
    hardwareAcceleration: draft.hardware,
  };
  const latest = useRef(settings);
  latest.current = settings;

  // The encoder is asked about exactly what the export would give it, for an 8-bit picture or a
  // 10-bit one: a bitrate above what it takes for this codec and size, or a kind of encoder the
  // browser does not have, otherwise fails the export after the person has been asked where to
  // save it. Like the encoders themselves, the answer is kept with the question it belongs to.
  const encoding = !audioOnly && !gif && videoCodec ? settings : null;
  const question = encoding ? encodingKey(encoding) : null;
  const [answered, setAnswered] = useState<{ key: string; verdict: EncoderVerdict } | null>(null);
  useEffect(() => {
    if (question === null) return;
    let cancelled = false;
    void askEncoder(latest.current).then((verdict) => {
      if (!cancelled) setAnswered({ key: question, verdict });
    });
    return () => {
      cancelled = true;
    };
  }, [question]);
  const verdict = answered?.key === question ? answered.verdict : null;
  const refused = verdict && !verdict.accepted ? verdict : null;

  // Look for media the export cannot get at while the settings are still on screen, so the gaps
  // are known before a long render and not after it. Only the range and whether there is a
  // picture and sound decide which clips count.
  const choosing = phase.kind === 'idle' || phase.kind === 'error' || phase.kind === 'waiting';
  const scope = `${audioOnly}|${gif}|${span.in}|${span.out}`;
  /** What the list in `problems` was made for. */
  const checked = useRef<{ project: Project; scope: string } | null>(null);
  useEffect(() => {
    if (!choosing) return;
    let cancelled = false;
    const look = async () => {
      const found = await checkExportMedia(
        project,
        session.exportResolver(),
        latest.current,
        session.serverName.none ? null : session.serverName.short,
      ).catch(() => []);
      if (cancelled) return;
      checked.current = { project, scope };
      setProblems(found);
      // Nothing in the project changes when the connection comes back, so that is looked for.
      if (found.some(isUnreachable)) timer = setTimeout(look, LOOK_AGAIN_MS);
    };
    // Edits by collaborators arrive in bursts; one look after they settle is enough.
    let timer = setTimeout(look, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [session, project, choosing, scope]);

  // What is known to be missing of files that are here and open: a stretch the preview has come upon,
  // the end of a file that was cut off. The export would tell of it afterwards.
  const faults = useSyncExternalStore(session.thumbs.subscribeFaults, session.thumbs.getFaultsVersion);
  /** Everything a file of `p` will be without, given what a look at its media has `found`. */
  const lacking = (p: Project, found: readonly ExportWarning[]): ExportWarning[] => {
    const parts = missingParts(p, session.thumbs, span.in, span.out);
    return [
      ...found,
      ...knownLosses(
        p,
        parts.filter((m) => (m.part === 'sound' ? !gif : !audioOnly)),
        found,
      ),
    ];
  };
  /** That of the project as it is on screen. Null until the first look has finished. */
  const gaps = useMemo(
    () => problems && lacking(project, problems),
    // `faults` says that the thumbnails have news of the files.
    [project, session, span.in, span.out, audioOnly, gif, problems, faults],
  );
  const coming = comingNotice(project, arriving);
  /** The files that can be waited for: somebody is sending them at this moment. */
  const expected = [...new Set((gaps ?? []).filter((w) => coming(w)).map((w) => w.assetId))];
  /** Ends the wait of an export that is held back: to go on with it, or not. */
  const goOn = useRef<(yes: boolean) => void>(() => {});
  useEffect(() => {
    if (phase.kind !== 'waiting' || !problems) return;
    // That a file has come is written into the project, and the look at the media is taken anew then.
    if (checked.current?.project !== project || checked.current.scope !== scope) return;
    const away = (w: ExportWarning) => w.reason === 'missing' || isUnreachable(w);
    if (!problems.some((w) => away(w) && phase.files.includes(w.assetId))) goOn.current(true);
  }, [phase, problems, project, scope]);
  const blacks = useMemo(
    () => (audioOnly ? [] : findBlack(project, span.in, span.out)),
    [project, span.in, span.out, audioOnly],
  );

  // A GIF is not a video with a description under it.
  const chapters = useMemo(
    () => (gif ? null : chaptersOf(project, { in: span.in, out: span.out })),
    [project, span.in, span.out, gif],
  );

  useEffect(() => {
    closed.current = false;
    const off = guardLeaving(() => (abort.current ? 'export' : null));
    return () => {
      off();
      closed.current = true;
      // The dialog goes with the editor when the project is left. An export has nobody then to
      // show its progress to, to cancel it or to hand its file to, and ends there. The person was
      // asked before, unless the project went by itself: another tab has moved or deleted it.
      if (!abort.current) return;
      abort.current.abort();
      toast('The export was stopped.', 'info');
    };
  }, []);

  /**
   * Hold an export back until these files have come, or until the person goes on without them. False
   * when it is not to begin at all. The place it goes to has been asked for by then: a browser opens
   * that prompt only for a press, and nobody need be there when the wait is over.
   */
  const waitFor = async (files: ID[]): Promise<boolean> => {
    const ctrl = new AbortController();
    abort.current = ctrl;
    const letSleep = keepAwake(() => {});
    setPhase({ kind: 'waiting', files });
    const yes = await new Promise<boolean>((resolve) => {
      goOn.current = resolve;
      ctrl.signal.addEventListener('abort', () => resolve(false));
    });
    letSleep();
    abort.current = null;
    if (!yes) setPhase({ kind: 'idle' });
    return yes;
  };

  /** One export, from the press of the button to the file or to whatever stopped it. */
  const run = async (awaited: ID[]) => {
    // Settings the encoder refuses are not started: the dialog says what to change. When its
    // answer is in, nothing is awaited for it.
    if (encoding && !(verdict ?? (await askEncoder(encoding))).accepted) return;
    if (closed.current) return;
    const resolver = session.exportResolver();
    const now = session.store.root();
    let known = problems ?? [];
    // The list on screen stands for what is being exported unless the project or the range has
    // changed under it, or it has not arrived yet. Then the look is taken now, and whatever the
    // person has not been shown is shown first: going ahead takes a second, informed press.
    // (When the list is current nothing is awaited here, so the browser still counts the save
    // prompt below as part of the press.)
    if (checked.current?.project !== now || checked.current.scope !== scope) {
      setChecking(true);
      const named = session.serverName.none ? null : session.serverName.short;
      const found = await checkExportMedia(now, resolver, settings, named).catch(() => []);
      if (closed.current) return;
      setChecking(false);
      checked.current = { project: now, scope };
      const unseen = hasUnseen(lacking(now, found), gaps ?? []);
      setProblems((known = found));
      if (unseen) return;
    }
    const ext = draft.container;
    const name = `${s.name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Untitled'}.${ext}`;

    // Prefer streaming straight to disk: no size limit and no second copy held in memory.
    let writable: FileSystemWritableFileStream | undefined;
    const picker = (
      window as unknown as { showSaveFilePicker?: (o: unknown) => Promise<FileSystemFileHandle> }
    ).showSaveFilePicker;
    if (picker && estBytes > 64 * 1024 * 1024) {
      try {
        const handle = await picker({
          suggestedName: name,
          types: [
            {
              description: CONTAINER_LABELS[draft.container],
              accept: { [fileTypeOf(draft.container)]: [`.${ext}`] },
            },
          ],
        });
        writable = await handle.createWritable();
      } catch (err) {
        if (closed.current || (err as DOMException)?.name === 'AbortError') return;
        // The browser would not ask, or would not let the file be written. The export is not
        // lost to that: it is built in memory and downloaded, and the person is told why the
        // question they expected never came.
        toast(
          `This export cannot be written straight to a file, so it will be downloaded when it is done. The browser’s reason: ${err instanceof Error && err.message ? err.message : String(err)}`,
          'error',
        );
      }
      // The prompt is the browser's own and stays open over whatever becomes of the page under
      // it: the dialog can be gone by the time it is answered, with a session that had to be
      // opened afresh or a project that was left. Nothing is exported for a dialog that is not
      // there, and the file is left as the prompt made it.
      if (closed.current) {
        await writable?.abort().catch(() => {});
        return;
      }
    }

    if (awaited.length && !(await waitFor(awaited))) {
      await writable?.abort().catch(() => {});
      return;
    }

    session.hush();
    setLate(session.arriving.get());
    const ctrl = new AbortController();
    abort.current = ctrl;
    setPhase({
      kind: 'running',
      progress: { phase: 'preparing', frame: 0, totalFrames: 1, speed: 0, etaSeconds: 0, elapsedSeconds: 0 },
      warnings: [],
    });
    setAwake(null);
    const letSleep = keepAwake(setAwake);
    try {
      const result = await exportProject(session.store.root(), resolver, settings, {
        writable,
        signal: ctrl.signal,
        speech: session.speech,
        withoutServer: known.some(isUnreachable),
        serverName: session.serverName.none ? null : session.serverName.short,
        onProgress: (progress) => {
          const show = () => setPhase((prev) => (prev.kind === 'running' ? { ...prev, progress } : prev));
          // The engine goes on to put the file in place as soon as it has said so, and from then
          // on a cancel changes nothing. Cancel is withdrawn before this returns, so that no press
          // can find the button live and be ignored.
          if (progress.phase === 'saving') flushSync(show);
          else show();
        },
        onWarning: (w) => {
          // Noise that is still there is no gap, and is only told of when all is done.
          if (leavesNoise(w)) return;
          setPhase((prev) => (prev.kind === 'running' ? { ...prev, warnings: [...prev.warnings, w] } : prev));
        },
      });
      if (result.blob) downloadBlob(result.blob, name);
      console.info('[export] finished', {
        frames: result.frames,
        seconds: result.seconds,
        ...result.timings,
      });
      onboarding.did(session.id, 'export');
      setPhase({
        kind: 'done',
        blob: result.blob,
        name,
        seconds: result.seconds,
        bytes: result.blob?.size ?? null,
        warnings: result.warnings,
      });
    } catch (err) {
      if (err instanceof ExportCancelled) setPhase({ kind: 'idle' });
      else {
        console.error(err);
        setPhase({ kind: 'error', message: whyExportFailed(err) });
      }
    } finally {
      letSleep();
      abort.current = null;
    }
  };

  // A press starts one export, and until that one has ended another press starts nothing. The
  // button can still be pressed for a while after it was: while the encoder's answer is awaited,
  // and again between the save prompt and the render. An export started then would run beside
  // the first, where Cancel stops only the later of the two.
  const exporting = useRef(false);
  const start = async (awaited: ID[] = []) => {
    if (exporting.current) return;
    exporting.current = true;
    try {
      await run(awaited);
    } finally {
      exporting.current = false;
    }
  };

  const close = () => {
    closed.current = true;
    abort.current?.abort();
    onClose();
  };
  const show = (place: ProblemPlace) => {
    close();
    // A problem is that of a clip on the main timeline, and is shown there.
    leaveSequence(session, useUI.getState().seqPath.length);
    // Somebody may have deleted the clip since. Its place is shown all the same.
    useUI.getState().select(session.store.root().clips[place.clipId] ? [place.clipId] : []);
    cmd.seek(place.frame);
  };

  /** Go to a frame of the main timeline that is black, or into the compound clip that is. */
  const showBlack = (frame: number) => {
    close();
    cmd.seekMain(frame);
  };
  const openBlack = ({ cause, from }: Black) => {
    if (cause.kind !== 'inside') return;
    showBlack(from);
    enterSequence(session, cause.seq, cause.clipId);
  };
  const exportUpTo = (frame: number) => {
    const before = draft.range;
    markMain(session, { in: inOut ? range.in : null, out: frame });
    update({ range: 'inout' });
    return () => {
      markMain(session, range);
      update({ range: before });
    };
  };

  /** What the marks were shortened to for a GIF, and how that is taken back. */
  const shortened = useRef<{ to: MarkedRange; back: () => void } | null>(null);
  /** Shorten the range to what a GIF holds. The button goes with it, and the keyboard rests on the dialog. */
  const takeFirst = () => {
    spendKeys();
    content.current?.closest<HTMLElement>('[role="dialog"]')?.focus();
    const out = span.in + Math.floor((GIF_SECONDS * s.fpsNum) / s.fpsDen);
    shortened.current = { to: { in: inOut ? range.in : null, out }, back: exportUpTo(out) };
  };
  // It is the GIF that holds no more. The film that is exported after it is whole, and on the timeline the
  // marks are where the person had them: what is inserted next goes by them.
  const lengthen = () => {
    const was = shortened.current;
    shortened.current = null;
    const marks = rangeOfMain(useUI.getState().seqPath, session.player?.getState().range ?? null);
    if (was && sameMarks(marks, was.to)) was.back();
  };
  useEffect(() => (gif ? lengthen : undefined), [gif]);

  /** There is nothing to export, or this browser cannot make the file. */
  const unable =
    nothing || tooLong || noVideoEncoder || noFormat !== null || support === null || refused !== null;
  const heights = heightsFor(s, draft.height).map((h) => {
    const at = sizeAt(s, h);
    return {
      value: h,
      label: `${describeSize(at.width, at.height)}${h === s.height ? ' · project' : ''}`,
    };
  });

  if (phase.kind === 'waiting') {
    const one = phase.files.length === 1;
    return (
      <Dialog
        solid
        title="Waiting to export"
        onClose={() => {}}
        icon={<Film size={18} style={{ color: 'var(--accent)' }} />}
        footer={
          <>
            <Button key="cancel" onClick={() => abort.current?.abort()}>
              Cancel export
            </Button>
            <Button key="without" onClick={() => goOn.current(true)}>
              Export without {one ? 'it' : 'them'}
            </Button>
          </>
        }
      >
        <div className="exp__run" ref={content}>
          {phase.files.map((id) => (
            <div key={id}>{awaitedNotice(project, arriving, id)}</div>
          ))}
          <p className="form__hint">
            The export begins by itself when {one ? 'the file has' : 'the files have'} come. Keep this tab
            open and the computer awake.
          </p>
        </div>
      </Dialog>
    );
  }

  if (phase.kind === 'running') {
    const p = phase.progress;
    // Music that goes down for a voice waits until it is known where somebody speaks, and Clear voice for its noise.
    const listening = p.phase === 'preparing' && p.listening !== undefined;
    const forSpeech = listening && speechFiles(project).length > 0;
    // And a GIF until the colours it is made of are chosen.
    const colours = p.phase === 'preparing' && p.colours !== undefined;
    const part = listening
      ? p.listening!
      : colours
        ? p.colours!
        : p.totalFrames
          ? p.frame / p.totalFrames
          : 0;
    const pct = Math.min(100, part * 100);
    const stage = listening
      ? listeningFor(project).stage
      : colours
        ? 'Choosing the colours'
        : p.phase === 'preparing'
          ? 'Preparing'
          : p.phase === 'finalizing'
            ? 'Writing file'
            : saving
              ? 'Saving file'
              : audioOnly
                ? 'Mixing audio'
                : 'Rendering';
    const doing = audioOnly
      ? 'The sound is mixed on this machine.'
      : `Rendering happens on this machine, frame by frame${gif ? '' : ', at full quality'}.`;
    // What there is to do about gaps is to cancel, and that is said for as long as it can be
    // done: not while the file is being put in place, beside a Cancel that is withdrawn.
    const gapsAdvice = saving
      ? null
      : phase.warnings.some((w) => w.reason === 'timeout')
        ? 'A file that keeps the export waiting can cost up to eight seconds on every frame of its clip. Cancel to sort the media out first, or let the export run on.'
        : phase.warnings.every((w) => w.part === 'compound')
          ? 'Cancel to sort that out first, or let the export run on.'
          : 'Cancel to sort the media out first, or let the export run on.';
    return (
      <Dialog
        solid
        title="Exporting…"
        onClose={() => {}}
        // Nothing turns here: the bar below says that it goes on, and how far it is.
        icon={<Film size={18} style={{ color: 'var(--accent)' }} />}
        footer={
          <Button
            key="cancel"
            variant={phase.warnings.length ? 'danger' : 'default'}
            disabled={saving}
            onClick={() => abort.current?.abort()}
          >
            Cancel export
          </Button>
        }
      >
        <div className="exp__run" ref={content}>
          <div className="exp__pct mono" aria-hidden="true">
            {pct.toFixed(0)}%
          </div>
          <div
            className="progress exp__bar"
            role="progressbar"
            aria-label="Export progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(pct)}
            aria-valuetext={`${pct.toFixed(0)}%, ${stage.toLowerCase()}`}
          >
            <i style={{ width: `${pct}%` }} />
          </div>
          <dl className="kv">
            <dt>Stage</dt>
            <dd>{stage}</dd>
            {!audioOnly && !listening && !colours && (
              <>
                <dt>Frame</dt>
                <dd>
                  {p.frame.toLocaleString()} / {p.totalFrames.toLocaleString()}
                </dd>
                <dt>Speed</dt>
                <dd>
                  {p.speed.toFixed(1)} fps
                  {fps > 0 && p.speed > 0 ? ` · ${(p.speed / fps).toFixed(2)}× real time` : ''}
                </dd>
              </>
            )}
            {!listening && !colours && (
              <>
                <dt>Remaining</dt>
                <dd>{p.speed > 0 ? formatClock(p.etaSeconds) : '—'}</dd>
              </>
            )}
            <dt>Elapsed</dt>
            <dd>{formatClock(p.elapsedSeconds)}</dd>
          </dl>
          {phase.warnings.length > 0 && (
            <div className="callout callout--warn" role="status">
              <TriangleAlert />
              <div>
                <b>This export will have gaps.</b>
                <ProblemList
                  warnings={phase.warnings}
                  project={project}
                  coming={comingNotice(project, late, true)}
                />
                {gapsAdvice}
              </div>
            </div>
          )}
          <p className="form__hint">
            {saving
              ? 'The file is finished and is being saved to the location you chose. This last step cannot be cancelled.'
              : listening
                ? listeningFor(project).why
                : `${doing} ${
                    awake === false
                      ? 'Keep this tab visible and the computer awake: the export stands still while it sleeps.'
                      : 'The screen stays on until it is done. Keep this tab visible, and leave a laptop open.'
                  }`}
          </p>
        </div>
      </Dialog>
    );
  }

  if (phase.kind === 'done') {
    // Noise that is still there is no gap.
    const gappy = phase.warnings.some((w) => !leavesNoise(w));
    return (
      <Dialog
        title={gappy ? 'Exported with gaps' : 'Export complete'}
        onClose={close}
        icon={
          gappy ? (
            <TriangleAlert size={18} style={{ color: 'var(--amber)' }} />
          ) : (
            <CircleCheck size={18} style={{ color: 'var(--accent)' }} />
          )
        }
        footer={
          <>
            {phase.blob && (
              <Button key="again" icon={<Download />} onClick={() => downloadBlob(phase.blob!, phase.name)}>
                Download again
              </Button>
            )}
            <Button key="done" variant="primary" onClick={close} aria-describedby={summary}>
              Done
            </Button>
          </>
        }
      >
        <div className="exp" ref={content}>
          <div className="exp__done" role="status" id={summary}>
            <Film />
            <div>
              <b dir="auto">{phase.name}</b>
              <span>
                {phase.bytes !== null
                  ? `${formatBytes(phase.bytes)} · `
                  : 'Saved to the location you chose · '}
                rendered in {formatClock(phase.seconds, true)}
              </span>
            </div>
          </div>
          {phase.warnings.length > 0 && (
            <div className="callout callout--warn">
              <TriangleAlert />
              <div>
                <b>
                  {gappy
                    ? 'The file was written, but not everything is in it.'
                    : 'Everything is in the file, and some noise is still there.'}
                </b>
                <ProblemList
                  warnings={phase.warnings}
                  project={project}
                  coming={comingNotice(project, late, true)}
                  onShow={show}
                />
                Pick a timecode to go to that clip.
              </div>
            </div>
          )}
          {chapters && <ChaptersRow chapters={chapters} />}
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      title="Export"
      wide
      onClose={close}
      footer={
        <>
          <span className="exp__est mono">
            {formatClock(seconds, true)}
            {!gif || typeof gifBytes === 'number'
              ? ` · ≈ ${formatBytes(estBytes)}`
              : measuring && gifBytes === null
                ? ' · working out the size…'
                : ''}
          </span>
          <span style={{ flex: 1 }} />
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            variant={expected.length ? 'default' : 'primary'}
            icon={<Download />}
            busy={checking}
            disabled={unable}
            onClick={() => void start()}
          >
            {checking ? 'Checking media…' : gaps?.length ? 'Export anyway' : 'Export'}
          </Button>
          {expected.length > 0 && (
            <Button variant="primary" disabled={checking || unable} onClick={() => void start(expected)}>
              Wait, then export
            </Button>
          )}
        </>
      }
    >
      <div className="exp" ref={content}>
        <div className="exp__presets">
          {presets.map((p) => (
            <button
              key={p.id}
              className="exp__preset"
              aria-pressed={gives(p, draft)}
              onClick={() => update(p.sets)}
            >
              <b>{p.label}</b>
              <span>{p.hint}</span>
            </button>
          ))}
        </div>
        {less && (
          <p className="exp__less">
            <TriangleAlert /> {less}
          </p>
        )}

        {phase.kind === 'error' && (
          <div className="callout exp__failed" role="alert">
            <CircleAlert />
            <div>
              <b>Export failed.</b> {phase.message}
            </div>
          </div>
        )}
        {end === 0 && (
          <div className="callout callout--warn">
            <TriangleAlert />
            <div>The timeline is empty — add a clip before exporting.</div>
          </div>
        )}
        {end > 0 && nothing && (
          <div className="callout callout--warn">
            <TriangleAlert />
            <div>
              There is nothing between the in and the out point: they are past the end of the timeline. Choose
              “Entire timeline”, or mark another part.
            </div>
          </div>
        )}
        {silent && (
          <div className="callout callout--warn" role="status">
            <TriangleAlert />
            <div>
              Nothing is heard in this {inOut && lessThanAll ? 'part' : 'film'}, so the file would be silent.
              Look whether a track or a clip is muted.
            </div>
          </div>
        )}
        {tooLong && (
          <div className="callout callout--warn">
            <TriangleAlert />
            <div>
              A GIF is {GIF_SECONDS} seconds long at most, and this is {formatClock(seconds, true)}. Mark a
              shorter part with I and O, or take the beginning.
              <div className="exp__acts">
                <Button size="sm" onClick={takeFirst}>
                  {`Only the first ${GIF_SECONDS} seconds`}
                </Button>
              </div>
            </div>
          </div>
        )}
        {refused && videoCodec && (
          <div className="callout callout--warn exp__refused" role="alert">
            <TriangleAlert />
            <div>
              {refusalNotice(refused, {
                codec: `${hdr ? '10-bit ' : ''}${VIDEO_CODEC_LABELS[videoCodec] ?? videoCodec}`,
                size: describeSize(width, height),
                bitrate: videoBitrate,
                hardware: draft.hardware,
              })}
            </div>
          </div>
        )}
        {!!gaps?.length && (
          <div className="callout callout--warn" role="alert">
            <TriangleAlert />
            <div>
              <b>Not everything can be exported.</b>
              <ProblemList warnings={gaps} project={project} coming={coming} onShow={show} />
              Pick a timecode to go to that clip, or export anyway.
              {gaps.some(isUnreachable) && ` ${atStart(server.short)} is asked again every few seconds.`}
            </div>
          </div>
        )}

        <BlackNotice
          project={project}
          blacks={blacks}
          span={span}
          range={range}
          onShow={showBlack}
          onOpen={openBlack}
          onUpTo={exportUpTo}
          onSoundOnly={() => update(forSound)}
        />

        {!audioOnly && <HiddenNotice project={project} span={span} onShow={showBlack} />}

        <div className="exp__cols">
          <div className="form">
            <div className="color__group">{audioOnly || gif ? 'File' : 'Video'}</div>
            <Row label="Format">
              <Select<ExportContainer>
                value={draft.container}
                options={formatOptions(usual)}
                onChange={(container) =>
                  update({ container, audioKbps: nearestRate(container, draft.audioKbps) })
                }
              />
            </Row>
            {audioOnly && (
              <p className="form__hint" style={{ margin: 0 }}>
                {NO_MP3}
              </p>
            )}
            {gif && (
              <>
                <Row label="Size">
                  <Select<GifSide>
                    value={draft.gifSide}
                    options={GIF_SIDES.map((side) => {
                      const at = gifSize(s, side);
                      return { value: side, label: describeSize(at.width, at.height) };
                    })}
                    onChange={(gifSide) => update({ gifSide })}
                  />
                </Row>
                <Row label="Frame rate">
                  <span className="insp__read">{describeFps(rate)} fps</span>
                </Row>
              </>
            )}
            {!audioOnly && !gif && (
              <>
                <Row label="Codec">
                  {support === null ? (
                    <span className="hstack muted" style={{ fontSize: 12 }}>
                      <span className="spinner" /> Checking encoders
                    </span>
                  ) : videoCodec ? (
                    <Select<VideoCodec>
                      value={videoCodec}
                      options={support.video.map((c) => ({ value: c, label: VIDEO_CODEC_LABELS[c] ?? c }))}
                      onChange={(videoCodec) => update({ videoCodec })}
                    />
                  ) : (
                    <span style={{ color: 'var(--red)', fontSize: 12 }}>
                      No encoder available for this format{hdr ? ' in 10-bit' : ''}
                    </span>
                  )}
                </Row>
                <Row label="Resolution">
                  <Select value={draft.height} options={heights} onChange={(h) => update({ height: h })} />
                </Row>
                <Row label="Frame rate">
                  <Select
                    value={draft.fps}
                    options={[
                      { value: 'project', label: `${describeFps(s)} fps · project` },
                      ...FRAME_RATE_PRESETS.map((f) => ({ value: f.label, label: `${f.label} fps` })),
                    ]}
                    onChange={(v) => update({ fps: v })}
                  />
                </Row>
                <Row label="Quality">
                  <Segmented<Quality>
                    block
                    value={draft.quality}
                    options={[
                      { value: 'low', label: 'Low' },
                      { value: 'medium', label: 'Medium' },
                      { value: 'high', label: 'High' },
                      { value: 'max', label: 'Max' },
                    ]}
                    onChange={(quality) => update({ quality, customMbps: null })}
                  />
                </Row>
                <Row label="Bitrate">
                  <NumberField
                    value={videoBitrate / 1e6}
                    onChange={(v) => update({ customMbps: Math.max(0.2, Math.round(v * 10) / 10) })}
                    min={0.2}
                    max={400}
                    step={0.1}
                    precision={1}
                    suffix="Mbps"
                  />
                  {draft.customMbps !== null && (
                    <Button size="sm" variant="ghost" onClick={() => update({ customMbps: null })}>
                      Auto
                    </Button>
                  )}
                </Row>
                {hdrProject && (
                  <Row label="Dynamic range">
                    <Select<ExportDynamicRange>
                      value={draft.dynamicRange}
                      options={[
                        { value: 'pq', label: 'HDR10 — Rec.2100 PQ, 10-bit' },
                        { value: 'hlg', label: 'HLG — Rec.2100, 10-bit' },
                        { value: 'sdr', label: 'SDR — tone-mapped Rec.709' },
                      ]}
                      onChange={(dynamicRange) => update({ dynamicRange })}
                    />
                  </Row>
                )}
              </>
            )}
          </div>
          <div className="form">
            {!gif && (
              <>
                <div className="color__group">Audio</div>
                <Row label="Codec">
                  {audioOnly ? (
                    <span className="insp__read">{describeSound(draft.container, s.sampleRate)}</span>
                  ) : (
                    <Select<AudioCodec>
                      value={audioCodec}
                      options={(support?.audio.length ? support.audio : [audioCodec]).map((c) => ({
                        value: c,
                        label: AUDIO_CODEC_LABELS[c] ?? c,
                      }))}
                      onChange={(audioCodec) => update({ audioCodec })}
                    />
                  )}
                </Row>
                {draft.container !== 'wav' && (
                  <Row label="Bitrate">
                    <Select
                      value={draft.audioKbps}
                      options={soundRates(draft.container).map((k) => ({ value: k, label: `${k} kbps` }))}
                      onChange={(audioKbps) => update({ audioKbps })}
                    />
                  </Row>
                )}
              </>
            )}
            <div className="color__group" style={gif ? undefined : { marginTop: 10 }}>
              Range
            </div>
            <Row label="Export">
              <Segmented
                block
                ariaLabel="Export range"
                value={draft.range}
                options={[
                  { value: 'all', label: 'Entire timeline' },
                  { value: 'inout', label: 'In to out' },
                ]}
                onChange={(r) => update({ range: r === 'inout' && !range ? 'all' : r })}
              />
            </Row>
            {seqPath.length > 0 && (
              <p className="form__hint" style={{ margin: 0 }}>
                Exports the main timeline.
              </p>
            )}
            {range && (
              <p className="form__hint exp__range" data-part={inOut && lessThanAll ? '' : undefined}>
                {describeRange(range, marked, end, s)}
              </p>
            )}
            {!range && (
              <p className="form__hint" style={{ margin: 0 }}>
                Press I and O {seqPath.length ? 'there' : 'on the timeline'} to mark a range.
              </p>
            )}
            {chapters && <ChaptersRow chapters={chapters} />}
            {!audioOnly && !gif && (
              <>
                <div className="color__group" style={{ marginTop: 10 }}>
                  Encoder
                </div>
                <Row label="Acceleration">
                  <Select
                    value={draft.hardware}
                    options={[
                      { value: 'no-preference', label: 'Automatic' },
                      { value: 'prefer-hardware', label: 'Prefer GPU encoder' },
                      { value: 'prefer-software', label: 'Prefer software encoder' },
                    ]}
                    onChange={(hardware) => update({ hardware })}
                  />
                </Row>
              </>
            )}
          </div>
        </div>

        <div className="callout">
          <Info />
          <div>
            {audioOnly
              ? SOUND_SAYS[draft.container]
              : gif
                ? GIF_SAYS
                : `${describeSize(width, height)} at ${describeFps(rate)} fps${hdr ? ', 10-bit HDR' : ''}. Your browser encodes the file locally — nothing is uploaded. Available codecs depend on the browser and GPU.`}
            {gifHeavy(gif && typeof gifBytes === 'number' ? gifBytes : null) &&
              ' This one is too large for many chats. A smaller size or a shorter part helps.'}
            {pixels > 8294400 &&
              !audioOnly &&
              ' Above 4K some hardware encoders refuse; if export fails, try AV1 / VP9 or the software encoder.'}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
