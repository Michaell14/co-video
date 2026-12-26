import { useState, type ReactNode } from 'react';
import { Button, Dialog } from '../../ui/core';
import { usePastedLink } from './usePastedLink';

/** A button that asks for a link, which is what many of the screens around sharing come down to. */
export function PasteALink({ children, primary }: { children: ReactNode; primary?: boolean }) {
  const [pasting, setPasting] = useState(false);
  return (
    <>
      <Button variant={primary ? 'primary' : 'default'} size="lg" onClick={() => setPasting(true)}>
        {children}
      </Button>
      {pasting && <JoinDialog onClose={() => setPasting(false)} />}
    </>
  );
}

/** Asks for a link somebody was sent, and goes there. `onGone`: the link was followed on this page. */
export function JoinDialog({ onClose, onGone = onClose }: { onClose: () => void; onGone?: () => void }) {
  const link = usePastedLink({
    label: 'Share link',
    placeholder: 'https://…/app/#/p/…',
    notOne: 'That does not look like a Tandem share link.',
    autoFocus: true,
    onGone,
  });
  return (
    <Dialog
      title="Join a project"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={link.go} disabled={link.empty}>
            Join
          </Button>
        </>
      }
    >
      <div className="form">
        <p className="form__hint" style={{ marginTop: 0 }}>
          Paste the link someone shared with you. The link itself carries your access level — treat it like a
          key.
        </p>
        {link.field}
        {link.problem}
      </div>
    </Dialog>
  );
}
