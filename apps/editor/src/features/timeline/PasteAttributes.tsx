import { useId, useState } from 'react';
import { ClipboardPaste } from 'lucide-react';
import type { Clip } from '@tandem/core';
import { useProject } from '../../session/hooks';
import { partsFor } from '../../state/attributes';
import { cmd } from '../../state/commands';
import { useUI, type AttributePart } from '../../state/ui';
import { Button, Dialog, Labelled, LabelText, Switch } from '../../ui/core';

/** What each part is called here, and what there is in it. */
const PARTS: Record<AttributePart, { name: string; holds: string }> = {
  grade: { name: 'Grade', holds: 'Everything in the colour panel, with the LUT' },
  look: { name: 'Look', holds: 'With its strength, or none' },
  effects: { name: 'Effects', holds: 'All of them, in place of those the clip has' },
  text: { name: 'Text style', holds: 'Font, size, colours and animation, not the words' },
  transform: { name: 'Transform', holds: 'Position, scale, rotation, opacity, crop, flip, fit and anchor' },
  mask: { name: 'Mask', holds: 'Its shape, or none' },
  sound: { name: 'Sound', holds: 'Volume, pan, fades and Clear voice' },
  keyframes: { name: 'Keyframes', holds: 'Off: what moves is pasted as it is at the start' },
};

/**
 * Which of the copied attributes to paste onto the selected clips. It lists the parts that the copy
 * has something for and that go onto clips of the kinds that are selected. What is chosen is what
 * the shortcut pastes from then on (see `pasteParts`).
 */
export function PasteAttributesDialog({ onClose }: { onClose: () => void }) {
  const what = useId();
  const copied = useUI((s) => s.attributes);
  const selection = useUI((s) => s.selection);
  const chosen = useUI((s) => s.pasteParts);
  const [parts, setParts] = useState<readonly AttributePart[]>(chosen);
  // As JSON, so that the dialog is not drawn again at every edit of somebody else.
  const kinds = useProject((p) =>
    JSON.stringify(selection.flatMap((id) => (p.clips[id] ? [p.clips[id].type] : []))),
  );
  const clips = JSON.parse(kinds) as Clip['type'][];
  const offered = copied ? partsFor(copied, clips) : [];
  const wanted = offered.filter((part) => parts.includes(part));
  const nothing = !wanted.some((part) => part !== 'keyframes');
  const paste = (): void => {
    // A part that is not on the list was not decided about: it stays as it was chosen before.
    useUI.getState().set({ pasteParts: [...parts] });
    onClose();
    cmd.pasteAttributes(wanted);
  };
  return (
    <Dialog
      title="Paste attributes"
      narrow
      icon={<ClipboardPaste size={16} />}
      describedBy={what}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={nothing} onClick={paste}>
            Paste
          </Button>
        </>
      }
    >
      <div className="form paste-attrs">
        <p className="dialog__message" id={what}>
          Choose what the {clips.length === 1 ? 'selected clip takes' : `${clips.length} selected clips take`}{' '}
          over. The choice is kept for the next time.
        </p>
        {offered.map((part) => (
          <Labelled key={part} className="paste-attrs__part">
            <div>
              <LabelText>{PARTS[part].name}</LabelText>
              <span className="form__hint">{PARTS[part].holds}</span>
            </div>
            <Switch
              checked={parts.includes(part)}
              onChange={(on) => setParts(on ? [...parts, part] : parts.filter((other) => other !== part))}
            />
          </Labelled>
        ))}
      </div>
    </Dialog>
  );
}
