/**
 * “Record”: what is to be recorded and with which device, what the browser did not allow, and the
 * countdown. While it is recorded there is the bar (`RecorderBar.tsx`).
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { CircleDot, TriangleAlert } from 'lucide-react';
import { canCapture, captureDevices, type CaptureAsk, type CaptureKind } from '@tandem/engine';
import { useSession } from '../../session/hooks';
import { cancelRecording, recordWithout, startRecording } from '../../state/recorder';
import { useRecorder } from '../../state/recorderNow';
import { Button, Dialog, Labelled, LabelText, Select, Switch } from '../../ui/core';
import { Picture } from './Picture';
import './record.css';

type Devices = Awaited<ReturnType<typeof captureDevices>>;

const PARTS: { kind: CaptureKind; name: string; holds: string }[] = [
  { kind: 'screen', name: 'Screen', holds: 'The browser asks which screen, window or tab.' },
  {
    kind: 'computerSound',
    name: 'Computer sound',
    holds: 'The browser asks for it. Some computers offer it only for a browser tab.',
  },
  { kind: 'camera', name: 'Camera', holds: 'Beside a screen it is small, in the corner.' },
  { kind: 'microphone', name: 'Microphone', holds: 'On a track of its own.' },
];

/** What was chosen, for as long as the editor is open. The devices are gone by their id. */
let chosen: Record<CaptureKind, boolean> = {
  screen: true,
  computerSound: false,
  camera: false,
  microphone: true,
};
const picked: { camera?: string; microphone?: string } = {};

export function RecordDialog({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const { now, camera } = useRecorder();
  const step = now?.step ?? null;
  const what = useId();
  const [on, setOn] = useState(chosen);
  const [failed, setFailed] = useState<string | null>(null);
  const [devices, setDevices] = useState<Devices>({ cameras: [], microphones: [] });
  const can = canCapture();
  const wanted = PARTS.filter(({ kind }) => on[kind] && !can[kind]);

  // They have names only once the browser was allowed to use one, which can be since the last recording.
  useEffect(() => {
    const look = (): void => void captureDevices().then(setDevices);
    look();
    navigator.mediaDevices?.addEventListener('devicechange', look);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', look);
  }, []);

  // From the moment it is recorded, the bar shows it, and the editor is free.
  useEffect(() => {
    if (step === 'running' || step === 'keeping') onClose();
  }, [step, onClose]);

  // Each step has buttons of its own. The keyboard goes on at the last one, which goes ahead or takes back.
  const foot = useRef<HTMLSpanElement>(null);
  const last = useRef(step);
  useEffect(() => {
    if (last.current !== step && step !== 'asking')
      foot.current?.parentElement?.querySelector<HTMLElement>('button:last-of-type')?.focus();
    last.current = step;
  }, [step]);

  const start = (): void => {
    chosen = on;
    setFailed(null);
    const ask: CaptureAsk = {};
    for (const { kind } of wanted) ask[kind] = true;
    for (const [kind, list] of [
      ['camera', devices.cameras],
      ['microphone', devices.microphones],
    ] as const)
      if (ask[kind] && list.some(({ id }) => id === picked[kind])) ask[kind] = picked[kind];
    void startRecording(session, ask).then(setFailed);
  };
  const close = (): void => {
    cancelRecording();
    onClose();
  };

  const cancel = (
    <Button variant="ghost" onClick={close}>
      Cancel
    </Button>
  );
  let body: ReactNode;
  let footer: ReactNode;
  if (now?.step === 'counting') {
    body = (
      <div className="record-count">
        <Picture stream={camera} className="record-count__camera" />
        <strong className="mono" role="timer" aria-live="assertive">
          {now.left}
        </strong>
        <p className="dialog__message" id={what}>
          {PARTS.filter(({ kind }) => now.kinds.includes(kind))
            .map(({ name }, i) => (i ? name.toLowerCase() : name))
            .join(', ')}
        </p>
      </div>
    );
    footer = cancel;
  } else if (now?.step === 'without') {
    body = (
      <div className="form" id={what} role="alert">
        {now.missing.map((said) => (
          <p key={said} className="callout callout--warn">
            <TriangleAlert />
            <span>{said}</span>
          </p>
        ))}
      </div>
    );
    footer = (
      <>
        {cancel}
        <Button
          onClick={() => {
            cancelRecording();
            start();
          }}
        >
          Try again
        </Button>
        <Button variant="primary" onClick={recordWithout}>
          Record without {now.missing.length > 1 ? 'them' : 'it'}
        </Button>
      </>
    );
  } else {
    body = (
      <div className="form record-parts">
        <p className="dialog__message" id={what}>
          It will lie on the timeline where the playhead is now.
        </p>
        {failed && (
          <p className="callout callout--warn" role="alert">
            <TriangleAlert />
            <span>{failed}</span>
          </p>
        )}
        {PARTS.map(({ kind, name, holds }) => (
          <Labelled key={kind} className="record-parts__part">
            <div>
              <LabelText>{name}</LabelText>
              <span className="form__hint">{can[kind] ?? holds}</span>
              {on[kind] && !can[kind] && kind === 'camera' && (
                <Which kind={kind} name="Which camera" list={devices.cameras} />
              )}
              {on[kind] && !can[kind] && kind === 'microphone' && (
                <Which kind={kind} name="Which microphone" list={devices.microphones} />
              )}
            </div>
            {!can[kind] && <Switch checked={on[kind]} onChange={(set) => setOn({ ...on, [kind]: set })} />}
          </Labelled>
        ))}
      </div>
    );
    footer = (
      <>
        {cancel}
        <Button
          variant="primary"
          icon={<CircleDot />}
          busy={step === 'asking'}
          off={!wanted.length && 'Choose what is to be recorded first.'}
          onClick={start}
        >
          {step === 'asking' ? 'Answer the browser…' : 'Start'}
        </Button>
      </>
    );
  }
  return (
    <Dialog
      title="Record"
      narrow
      icon={<CircleDot size={16} />}
      describedBy={what}
      onClose={close}
      footer={
        <>
          <span ref={foot} hidden />
          {footer}
        </>
      }
    >
      {body}
    </Dialog>
  );
}

/** Which of several cameras or microphones. With one, or before the browser tells their names, it is not asked. */
function Which({
  kind,
  name,
  list,
}: {
  kind: 'camera' | 'microphone';
  name: string;
  list: Devices['cameras'];
}) {
  const [id, setId] = useState(picked[kind]);
  if (list.length < 2 || !list.some(({ label }) => label)) return null;
  const value = list.some((d) => d.id === id) ? id! : list[0].id;
  return (
    <Select
      ariaLabel={name}
      value={value}
      options={list.map((d, i) => ({ value: d.id, label: d.label || `${name.slice(6)} ${i + 1}` }))}
      onChange={(next) => {
        picked[kind] = next;
        setId(next);
      }}
    />
  );
}
