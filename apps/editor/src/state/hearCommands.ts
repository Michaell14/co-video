/**
 * The commands that listen to what is said: Clear voice, taking pauses out and lining clips up by what
 * is heard in them. They are part of `cmd` (`commands.ts`), which hands each on by name; whoever wants
 * one calls it there. What they do is in `clearVoice.ts`, `pauses.ts` and `lineUpSound.ts`.
 */
import { DEFAULT_CLEAR_VOICE, type ID } from '@tandem/core';
import { toast } from '../ui/core';
import { clearVoiceAt, setClearVoiceIn } from './clearVoice';
import { cmd, editing } from './commands';
import { useUI } from './ui';

const ui = () => useUI.getState();

/**
 * Set Clear voice on `ids`, else on the selected clips, and on what is linked to them: 0 to 100, one
 * step to undo. The inspector shows what comes of it, so only a refusal is said.
 */
export function setClearVoice(strength: number, ids?: readonly ID[], pieces = false): void {
  editing((s) => {
    const { done, said } = setClearVoiceIn(s, ids ?? ui().selection, strength, { pieces });
    if (!done) toast(said);
    else if (pieces) cmd.sayWithUndo(said, 'success');
  });
}

/** Clear voice on, as strong as it begins, or off where all of these clips have it. For the menu and the palette. */
export function toggleClearVoice(ids?: readonly ID[]): void {
  editing((s, p) => {
    const asked = ids ?? ui().selection;
    const { clips } = clearVoiceAt(s, asked);
    const on = clips.length > 0 && clips.every((id) => p.clips[id].clearVoice > 0);
    const { done, said } = setClearVoiceIn(s, asked, on ? 0 : DEFAULT_CLEAR_VOICE);
    if (done) cmd.sayWithUndo(said, 'success');
    else toast(said);
  });
}
