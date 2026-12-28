/** The row for whoever opens a project through somebody's link for the first time. */
import { useEffect, useState } from 'react';
import { isRandomUserName, type Role } from '@tandem/core';
import { usePeers, useProject, useServerName, useSession, useSessionMeta } from '../../session/hooks';
import { UNNAMED } from '../../session/presence';
import { typedName } from '../../session/registry';
import { whyFailed } from '../../session/serverName';
import { Button, TextField, toast } from '../../ui/core';
import { handFocus } from '../../ui/layers';
import { isPhone } from '../share/device';
import { sendToMyself } from '../share/screens';
import { onboarding } from './onboarding';
import { openGuide } from './state';

const MAY: Record<Exclude<Role, 'owner'>, string> = {
  editor: 'You can change everything, and everyone sees it at once.',
  commenter: 'You can watch and write comments. You cannot change the edit.',
  viewer: 'You can watch it being made. You cannot change it or comment.',
};

/** And on a phone, where there is less to do than on a computer. */
const MAY_ON_A_PHONE: typeof MAY = {
  editor:
    'On a phone you can watch, write comments and make plain cuts. For colour, sound and export, open the link on a computer.',
  commenter: 'Watch the film and write what you think. Each comment stays at its moment.',
  viewer: 'You can watch the film and read the comments.',
};

/**
 * Who shared the project: the name in the link, or the name an owner who is here has typed for
 * themselves. A made-up one would say nothing. Once known it stays, though they may leave.
 */
function useSharedBy(): string | null {
  const session = useSession();
  const peers = usePeers();
  const now =
    session.whereabouts?.by ??
    peers.find((p) => p.role === 'owner' && p.user.name !== UNNAMED && !isRandomUserName(p.user.name))?.user
      .name ??
    null;
  const [known, setKnown] = useState(now);
  useEffect(() => {
    if (now) setKnown(now);
  }, [now]);
  return now ?? known;
}

export function Joined({ role }: { role: Exclude<Role, 'owner'> }) {
  const session = useSession();
  const { user } = useSessionMeta();
  const server = useServerName();
  const phone = isPhone();
  const project = useProject((p) => p.settings.name);
  const by = useSharedBy();
  // The host, with another browser than the one the project was shared from.
  const mine = session.whereabouts?.whose === 'mine';
  // A name that was made up for them stands in the field as an example, and goes as they type.
  const [name, setName] = useState(() => typedName() ?? '');
  // It can be changed in the profile while the row is there.
  useEffect(() => setName(typedName() ?? ''), [user.name]);
  const rename = (): void => {
    if (name.trim() && name.trim() !== user.name) session.renameUser(name);
    else setName(typedName() ?? '');
  };
  const end = (row: Element): void => {
    rename();
    handFocus(row, () => document.querySelector<HTMLElement>('.work [role="tab"][tabindex="0"]'));
    onboarding.end('link');
  };

  /** The address of the page has the key taken out of it by now, so it is asked for. */
  const send = (): void =>
    void session
      .inviteLink(role)
      .then(sendToMyself, (err) => toast(whyFailed(err, server, 'Could not create a link'), 'error'));

  return (
    <section className="guiderow" aria-label="About this project" data-joined>
      <p className="guiderow__text">
        You are in <b>{project}</b>
        {mine ? ', shared from your computer' : by && <>, shared by {by}</>}.{' '}
        {(phone ? MAY_ON_A_PHONE : MAY)[role]}
        {phone && role === 'editor' && (
          <>
            {' '}
            <button type="button" className="link" onClick={send}>
              Send the link to myself
            </button>
          </>
        )}
      </p>
      <label className="guiderow__name">
        <span>Your name:</span>
        <TextField
          value={name}
          onChange={setName}
          placeholder={user.name}
          onBlur={rename}
          onEnter={rename}
          ariaLabel="Your name"
        />
      </label>
      <Button size="sm" variant="primary" onClick={(e) => end(e.currentTarget)}>
        Got it
      </Button>
      {/* What the guide shows is how it is done on a computer. */}
      {!phone && (
        <span className="guiderow__more">
          <span className="guiderow__ask">New to Tandem? </span>
          <button
            type="button"
            className="link"
            onClick={() => openGuide(role === 'editor' ? 'first-edit' : 'join')}
          >
            See how it works
          </button>
        </span>
      )}
    </section>
  );
}
