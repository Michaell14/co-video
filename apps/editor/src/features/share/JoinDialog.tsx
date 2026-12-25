import { Button, Dialog } from '../../ui/core';
import { usePastedLink } from './usePastedLink';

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
