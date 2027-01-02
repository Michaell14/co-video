import type { MouseEvent } from 'react';
import { CircleDot, Square } from 'lucide-react';
import { useSession, useSessionMeta } from '../../session/hooks';
import { openRecordDialog, stopRecording, whyNoRecording } from '../../state/recorder';
import { useRecorderStep } from '../../state/recorderNow';
import { useUI } from '../../state/ui';
import { Button, IconButton } from '../../ui/core';
import { isPhone } from '../share/device';
import './record.css';

/** “Record…” beside “Import”: with its word where there is nothing yet, else as a button of the bar. */
export function RecordButton({ word }: { word?: boolean }) {
  const session = useSession();
  const meta = useSessionMeta();
  const running = useRecorderStep() === 'running';
  useUI((s) => s.recording);
  // A phone has no program for it that could do more than its own camera does.
  if (isPhone()) return null;
  const off = running ? null : whyNoRecording(meta);
  const go = (e: MouseEvent<Element>): void =>
    running ? void stopRecording(e.currentTarget) : openRecordDialog(session);
  const icon = running ? <Square /> : <CircleDot />;
  if (word)
    return (
      <Button icon={icon} onClick={go} off={off}>
        {running ? 'Stop the recording' : 'Record…'}
      </Button>
    );
  return (
    <IconButton
      label={running ? 'Stop the recording' : 'Record screen, camera or sound…'}
      className={running ? 'record-stop' : undefined}
      onClick={go}
      off={off}
    >
      {icon}
    </IconButton>
  );
}
