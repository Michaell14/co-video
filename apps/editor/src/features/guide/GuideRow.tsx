import { useSession, useSessionMeta } from '../../session/hooks';
import { FirstEdit } from './FirstEdit';
import { Joined } from './Joined';
import { useOnboarding } from './onboarding';
import { isPhone } from '../share/device';
import '../share/share.css';
import './guide.css';

/**
 * The one row above the panels that says how things are done here: in a first project of one's own
 * the steps of an edit, and in a project somebody shared what may be done in it. For everybody else
 * there is none. It stands among the panels, so it covers nothing, and it never takes the keyboard.
 */
export function GuideRow() {
  const session = useSession();
  const { shared, role } = useSessionMeta();
  const { first, link } = useOnboarding();
  if (shared && role !== 'owner') return link === 'over' ? null : <Joined role={role} />;
  // The steps are those of a computer.
  if (isPhone() || !first || first === 'over' || first.project !== session.id || !session.canEdit)
    return null;
  return <FirstEdit done={first.done} />;
}
