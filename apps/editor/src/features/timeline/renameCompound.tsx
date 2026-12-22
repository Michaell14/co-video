/** Giving a compound clip another name, asked for from its menu on the timeline or in the library. */
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { sequenceOf, type ID } from '@tandem/core';
import { currentSession } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { Button, Dialog, TextField, toast } from '../../ui/core';

/**
 * Ask for the new name of the compound clip that shows the sequence `seq`. The dialog mounts
 * itself, as a question does (see `confirm`), so that a menu can open it wherever it is.
 */
export function renameCompound(seq: ID): void {
  const session = currentSession();
  const named = session && sequenceOf(session.store.get(), seq);
  if (!named) return;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const close = () => {
    root.unmount();
    host.remove();
  };
  root.render(
    <RenameDialog
      name={named.name}
      onClose={close}
      onRename={(name) => {
        close();
        // The name was typed for the project that was open when it was asked for.
        if (currentSession() !== session) return;
        // Someone else may have deleted it meanwhile, and then the name went nowhere.
        if (sequenceOf(session.store.get(), seq)) cmd.renameSequence(seq, name);
        else toast(`“${named.name}” no longer exists.`, 'info');
      }}
    />,
  );
}

function RenameDialog({
  name: before,
  onClose,
  onRename,
}: {
  name: string;
  onClose: () => void;
  onRename: (name: string) => void;
}) {
  const [name, setName] = useState(before);
  const field = useRef<HTMLDivElement>(null);
  // Typing replaces the old name; the arrow keys keep it to be corrected.
  useEffect(() => field.current?.querySelector('input')?.select(), []);
  const save = () => {
    if (name.trim()) onRename(name);
  };
  return (
    <Dialog
      title="Rename compound clip"
      narrow
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!name.trim()} onClick={save}>
            Rename
          </Button>
        </>
      }
    >
      <div ref={field}>
        <TextField
          value={name}
          onChange={setName}
          autoFocus
          ariaLabel="Name of the compound clip"
          onEnter={save}
          style={{ height: 32 }}
        />
      </div>
    </Dialog>
  );
}
