/**
 * The bar that is there while something is recorded: for how long, how loud, and the way to end it. It
 * lies with the notices and in the title of the page, which is all that is seen of it from another tab.
 */
import { useEffect } from 'react';
import { Square } from 'lucide-react';
import { useRecorder } from '../../state/recorderNow';
import { Button } from '../../ui/core';
import { Picture } from './Picture';
import './record.css';

const clock = (seconds: number): string => {
  const two = (n: number): string => String(n).padStart(2, '0');
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
};

/** What stands before the title of the page, up to and with the dot. */
const OURS = /^[^·]* · /;
let titled = false;
/** Put something before the title of the page, or take it away. The rest of it belongs to others. */
function sayInTitle(what: string | null): void {
  const bare = titled ? document.title.replace(OURS, '') : document.title;
  titled = what !== null;
  document.title = what === null ? bare : `${what} · ${bare}`;
}

/** The countdown and the time, in the title of the page. */
export function RecorderTitle() {
  const { now } = useRecorder();
  const says =
    now?.step === 'counting' ? `${now.left}…` : now?.step === 'running' ? `● ${clock(now.seconds)}` : null;
  useEffect(() => {
    if (says === null) return;
    sayInTitle(says);
    return () => sayInTitle(null);
  }, [says]);
  return null;
}

export function RecorderBar() {
  const { now, camera, screen, stop, throwAway } = useRecorder();
  if (now?.step === 'keeping')
    return (
      <div className="toast" role="status">
        <i className="spinner" />
        <span>Saving the recording…</span>
      </div>
    );
  if (now?.step !== 'running') return null;
  return (
    <section className="toast recorder" aria-label="Recording">
      {/* Without a screen it is what is recorded, and beside one only a look at oneself. */}
      {!screen && <Picture stream={camera} className="recorder__alone" />}
      <div className="recorder__row">
        {screen && <Picture stream={camera} className="recorder__camera" />}
        <span className="recorder__dot" />
        <span>Recording</span>
        {/* Read when somebody comes to it, and not every second. */}
        <span className="mono" role="timer" aria-live="off">
          {clock(now.seconds)}
        </span>
        {now.level !== null && (
          <span className="recorder__level" aria-hidden>
            <i style={{ transform: `scaleX(${Math.min(1, Math.sqrt(now.level)).toFixed(2)})` }} />
          </span>
        )}
        <Button size="sm" variant="ghost" onClick={(e) => throwAway(e.currentTarget)}>
          Throw away…
        </Button>
        <Button size="sm" variant="primary" icon={<Square />} onClick={(e) => stop(e.currentTarget)}>
          Stop
        </Button>
      </div>
      {now.note && <p className="recorder__note">{now.note}</p>}
    </section>
  );
}
