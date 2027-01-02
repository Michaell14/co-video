import { TriangleAlert } from 'lucide-react';
import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { mayLeave } from './features/editor/leaveProject';
import { GuideLayer } from './features/guide/Guide';
import { askForDeletedProjects, askToDeleteForEveryone } from './features/home/deletion';
import { Home } from './features/home/Home';
import { RecorderBar, RecorderTitle } from './features/record/RecorderBar';
import { ConnectScreen } from './features/share/ConnectScreen';
import { SharedScreen, UntestedBrowser, useInTheWay } from './features/share/screens';
import { atStake } from './session/leaving';
import { readRoute, type Route } from './session/links';
import { sweepLeftovers } from './session/projects';
import { useRecorderStep } from './state/recorderNow';
import { ContextMenuLayer, TooltipLayer } from './ui/core';
import { Notices } from './ui/Working';

const Editor = lazy(() => import('./features/editor/Editor').then((m) => ({ default: m.Editor })));
const ImportReports = lazy(() =>
  import('./features/library/ImportReports').then((m) => ({ default: m.ImportReports })),
);

const parseHash = (): Route => readRoute(location.hash);

export function navigate(projectId: string | null): void {
  location.hash = projectId ? `#/p/${projectId}` : '#/';
}

export function App() {
  const [route, setRoute] = useState<Route>(parseHash);
  useEffect(() => {
    /** The question whether the project that is open may be left. */
    let asking: AbortController | null = null;
    const onHash = (e: HashChangeEvent): void => {
      asking?.abort();
      asking = null;
      const here = new URL(e.oldURL || location.href).hash;
      const from = readRoute(here);
      const to = parseHash();
      const stays = to.screen === 'project' && from.screen === 'project' && to.projectId === from.projectId;
      const ask = new AbortController();
      const answer = from.screen === 'project' && !stays ? mayLeave(ask.signal) : true;
      if (answer === true) {
        setRoute(to);
        return;
      }
      // The project is still the one that is open until the person has answered, for the address as
      // well: a reload has to find it there.
      asking = ask;
      const there = location.hash;
      history.pushState(null, '', here);
      void answer.then((leave) => {
        if (asking === ask) asking = null;
        if (ask.signal.aborted) return;
        if (!leave) {
          // Whoever stays has not gone there to delete the project either, or to look for one.
          askToDeleteForEveryone(null);
          askForDeletedProjects(false);
          return;
        }
        history.pushState(null, '', there || '#/');
        setRoute(to);
      });
    };
    window.addEventListener('hashchange', onHash);
    return () => {
      asking?.abort();
      window.removeEventListener('hashchange', onHash);
    };
  }, []);

  useEffect(() => {
    void sweepLeftovers();
  }, []);

  useEffect(() => {
    // Never let the browser navigate away to a dropped file, or pinch-zoom the whole UI.
    const stop = (e: DragEvent) => e.preventDefault();
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey) e.preventDefault();
    };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    window.addEventListener('wheel', wheel, { passive: false });
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
      window.removeEventListener('wheel', wheel);
    };
  }, []);

  // Files can still be read for a project that was left. What there is to say of them comes with the
  // editor, which has been loaded then: the first page does not ask for it.
  const [wasOpen, setWasOpen] = useState(false);
  if (route.screen === 'project' && !wasOpen) setWasOpen(true);
  const inTheWay = useInTheWay(route);
  const recording = useRecorderStep();
  let screen: ReactNode;
  if (inTheWay) screen = inTheWay;
  else if (route.screen === 'project') {
    screen = (
      <Suspense fallback={<Splash label="Loading editor" />}>
        <Editor key={route.projectId} link={route} />
      </Suspense>
    );
  } else if (route.screen === 'connect') screen = <ConnectScreen link={route} />;
  else if (route.screen === 'shared') screen = <SharedScreen />;
  else screen = <Home />;
  return (
    <ErrorBoundary>
      <div className="shell">
        {!window.isSecureContext && <InsecureNotice />}
        <UntestedBrowser />
        <div className="shell__screen">{screen}</div>
      </div>
      {wasOpen && route.screen !== 'project' && (
        <Suspense fallback={null}>
          <ImportReports project={null} />
        </Suspense>
      )}
      <GuideLayer />
      <TooltipLayer />
      <ContextMenuLayer />
      <Notices also={(recording === 'running' || recording === 'keeping') && <RecorderBar />} />
      {recording && <RecorderTitle />}
    </ErrorBoundary>
  );
}

/**
 * Browsers keep video decoding, storage on the device, offline use, the clipboard and the
 * microphone for pages served over HTTPS or from localhost. On any other address the editor
 * opens and then plays, imports and exports nothing, and the errors that follow blame the browser
 * or the file. The cause is said once, above every screen, with what to do about it.
 */
function InsecureNotice() {
  return (
    <p className="callout callout--warn" role="alert">
      <TriangleAlert />
      <span>
        <b>Tandem needs HTTPS.</b> This address is neither HTTPS nor localhost, so the browser has switched
        off video decoding, storage on this device and offline use: media will not play, import or export
        here. Serve the editor over HTTPS.
      </span>
    </p>
  );
}

/**
 * Last line of defence. Project data lives in IndexedDB and on the server, written continuously, so
 * a crash in the interface never costs work: reloading picks up exactly where things were. Unless
 * the device had stopped taking what was done, which is asked while the project is still there.
 */
class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null; unsaved: boolean }> {
  override state = { error: null as Error | null, unsaved: false };
  static getDerivedStateFromError(error: Error) {
    return { error, unsaved: atStake().includes('unsaved') };
  }
  override componentDidCatch(error: Error) {
    console.error('[tandem] interface crashed', error);
  }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="splash" role="alert">
        <Logo size={40} />
        <div className="splash__title">Something went wrong</div>
        <p className="splash__text">
          {this.state.unsaved
            ? 'Your last changes could not be saved on this device. Reloading brings back the project as it was before them.'
            : 'Your project is safe — every edit is saved as you make it. Reloading will bring you right back.'}
        </p>
        <code className="splash__detail">{this.state.error.message.split('\n')[0]}</code>
        <div className="splash__actions">
          {parseHash().screen === 'project' && (
            // The way out when it is this project that fails, and reloading only fails again.
            <button
              className="btn btn--ghost btn--lg"
              onClick={() => {
                navigate(null);
                location.reload();
              }}
            >
              Back to projects
            </button>
          )}
          <button className="btn btn--primary btn--lg" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  }
}

/**
 * The screen for a wait with nothing to show yet. `steady` is for one that takes over from another
 * of the same kind: it is there at once instead of fading in a second time.
 */
export function Splash({
  label,
  steady,
  children,
}: {
  label: string;
  steady?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={steady ? 'splash splash--steady' : 'splash'}>
      <Logo size={40} />
      <div className="splash__label">
        <span className="spinner" />
        {label}
      </div>
      {children}
    </div>
  );
}

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden>
      <path
        d="M17 18.500c0-2.300 2.500-3.700 4.500-2.600l19 11c2 1.200 2 4 0 5.200l-19 11c-2 1.100-4.500-.3-4.500-2.600v-22z"
        fill="#8b7cff"
        fillOpacity=".9"
      />
      <path
        d="M27 21.500c0-2.300 2.500-3.700 4.500-2.600l19 11c2 1.200 2 4 0 5.200l-19 11c-2 1.100-4.500-.3-4.500-2.600v-22z"
        fill="#c6f84f"
      />
    </svg>
  );
}
