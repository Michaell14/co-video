/**
 * Captions from a text: what is said is pasted here, and the track is chosen on which it is said. The window
 * closes when it begins, and the bar over the timeline says how far it is. What was pasted is still here if
 * nothing comes of it.
 */
import { Check, Captions } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { formatTimecode, trackLabel, type ID } from '@tandem/core';
import { usePlayer, useProject, useSession, useSessionMeta } from '../../session/hooks';
import { draftOf, keepDraft, type CaptionDraft } from '../../state/captionBar';
import { hasTimes, whyNoVoice } from '../../state/captionCommands';
import { cmd } from '../../state/commands';
import { voiceTracks } from '../../state/textCaptions';
import { whatIsOn } from '../../state/trackNames';
import { whyNoEdit } from '../../state/why';
import { useWork, whyNoWork } from '../../state/working';
import { Button, Dialog, TextField } from '../../ui/core';
import './captions.css';

export function CaptionsDialog({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const refused = whyNoEdit(useSessionMeta());
  const p = useProject((now) => now);
  const player = usePlayer();
  useWork();
  const what = useId();
  const [draft, setDraft] = useState<CaptionDraft>(() => draftOf(session));
  const set = (change: Partial<CaptionDraft>): void => {
    const next = { ...draft, ...change };
    setDraft(next);
    keepDraft(session, next);
  };

  const tracks = voiceTracks(session);
  const chosen = (
    draft.voices ?? tracks.filter((t) => t.likely || tracks.length === 1).map(({ id }) => id)
  ).filter((id) => tracks.some((t) => t.id === id));
  const range = player?.getState().range ?? null;
  const marked = !!range && range.in !== null && range.out !== null ? { in: range.in, out: range.out } : null;
  const timed = hasTimes(draft.text);
  const off =
    refused ??
    (draft.text.trim() ? null : 'Paste the text first.') ??
    (timed ? null : (whyNoVoice(p) ?? (chosen.length ? whyNoWork() : 'Tick the track with the voice.')));
  const make = (): void => {
    onClose();
    const part = marked && draft.between ? { from: marked.in, to: marked.out } : {};
    void cmd.makeCaptions({ text: draft.text, tracks: chosen, ...part }, draft.voices === null);
  };
  const tick = (id: ID): void =>
    set({ voices: chosen.includes(id) ? chosen.filter((other) => other !== id) : [...chosen, id] });
  const timecode = (frame: number): string => formatTimecode(frame, p.settings);

  return (
    <Dialog
      title="Captions from a text"
      icon={<Captions size={16} />}
      describedBy={what}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" off={off} onClick={make}>
            {timed ? 'Add captions' : 'Make captions'}
          </Button>
        </>
      }
    >
      <div className="form captions">
        <p className="dialog__message" id={what}>
          Paste what is said in the film. Tandem does not recognise words: it lays your text roughly under the
          voice, and you put right what is off.
        </p>
        <TextField
          multiline
          rows={9}
          ariaLabel="What is said"
          placeholder="Hello and welcome to my kitchen. Today we bake bread…"
          value={draft.text}
          onChange={(text) => set({ text })}
          onEnter={off ? undefined : make}
        />
        {timed ? (
          <p className="form__hint captions__line">This text has times in it. They are kept as they are.</p>
        ) : (
          <>
            {tracks.length > 1 && (
              <fieldset className="captions__who">
                <legend>Who speaks</legend>
                {tracks.map(({ id }) => (
                  <Tick key={id} on={chosen.includes(id)} onPress={() => tick(id)}>
                    <span className="th__tag mono">{trackLabel(p, p.tracks[id])}</span>
                    <span className="captions__name">{whatIsOn(p, p.tracks[id])}</span>
                  </Tick>
                ))}
              </fieldset>
            )}
            {marked && (
              <Tick on={draft.between} onPress={() => set({ between: !draft.between })}>
                <span>
                  Only between the marks{' '}
                  <span className="mono captions__marks">
                    {timecode(marked.in)} – {timecode(marked.out)}
                  </span>
                </span>
              </Tick>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

function Tick({ on, onPress, children }: { on: boolean; onPress: () => void; children: ReactNode }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} className="captions__tick" onClick={onPress}>
      <span className="captions__box">{on && <Check />}</span>
      {children}
    </button>
  );
}
